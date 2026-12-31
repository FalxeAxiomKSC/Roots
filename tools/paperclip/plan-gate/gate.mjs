#!/usr/bin/env node
// Stands in front of `claude` when Paperclip wakes an agent. Set it as the agent's `command`.
// It starts claude only when the Claude plan has room, a few at a time, and otherwise keeps
// the wake waiting, so no wake is lost. If the plan cannot be read, nothing starts.
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLimits, STANDARD } from './limits.mjs';
import { aheadHours, nextPace, nextWindowPace, WINDOW_HOLD, WINDOW_SLOWER } from './pace.mjs';
import { readRuns, runCosts, splitUse } from './share.mjs';

const env = process.env;
// Paperclip hands its whole environment to every run. With these an agent could pass for any other, so they stop here.
for (const name of ['BETTER_AUTH_SECRET', 'PAPERCLIP_AGENT_JWT_SECRET', 'PAPERCLIP_SECRETS_MASTER_KEY']) delete env[name];
const CLAUDE = env.ROOTS_CLAUDE || 'claude';
const STATE = env.ROOTS_STATE_DIR || join(homedir(), '.roots-plan-gate');
// The program that prints how full the plan is, and what it is started with.
const READER = env.ROOTS_PLAN_READER
  ? [env.ROOTS_PLAN_READER]
  : ['python3', fileURLToPath(new URL('../../usage-guard/usage_check.py', import.meta.url))];
const ONE_AT_A_TIME = 0.6;
const AHEAD_SLOWER = 3; // hours ahead of the week's pace: one at a time
const AHEAD_HOLD = 5;
const MAX_RUNNING = Number(env.ROOTS_MAX_RUNNING || 3);
const RETRY_MS = 60_000; // after a reading that failed
const FRESH_MS = Number(env.ROOTS_FRESH_MS || 5 * 60_000);
const POLL_MS = Number(env.ROOTS_POLL_MS || 15_000);
const READ_TIMEOUT_MS = 90_000;

const args = process.argv.slice(2);
const say = (text) => console.error(`[plan gate] ${text}`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const planFile = join(STATE, 'plan.json');
const paceFile = join(STATE, 'pace.json');
const windowFile = join(STATE, 'window-pace.json');
const readingsFile = join(STATE, 'readings.jsonl');

function load(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
function save(file, value) {
  writeFileSync(`${file}.new`, JSON.stringify(value));
  renameSync(`${file}.new`, file);
}
function savedPlan() {
  const plan = load(planFile);
  return plan && Date.now() - plan.at < (plan.failed ? RETRY_MS : FRESH_MS) ? plan : null;
}

// When a process started, in ticks since the machine did; null if there is no such process.
function startOf(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  } catch {
    return null;
  }
}
// A lock is a file naming its owner: process id and start. The id alone is not enough, because after a restart of the
// container the same ids are given out again, and a lock from before would look alive for ever.
function lock(file) {
  try {
    writeFileSync(file, `${process.pid} ${startOf(process.pid)}`, { flag: 'wx' });
    return true;
  } catch {
    try {
      const [owner, start] = readFileSync(file, 'utf8').split(' ');
      // An empty file belongs to a process that is writing it right now, unless it is old.
      if (!owner && Date.now() - statSync(file).mtimeMs < 5_000) return false;
      if (!owner || !start || startOf(owner) !== start) rmSync(file, { force: true });
    } catch { /* its owner has just removed it */ }
    return false;
  }
}

// Exit code 1 or 2 from the reader means "the plan is filling up", so read what it printed.
const askReader = () => new Promise((done) => {
  execFile(READER[0], READER.slice(1), { timeout: READ_TIMEOUT_MS }, (_error, out) => {
    try {
      const { fiveHour, week, resetsAt, weekResetsAt } = JSON.parse(out);
      done(Number.isFinite(fiveHour) && Number.isFinite(week) ? { fiveHour, week, resetsAt, weekResetsAt } : null);
    } catch {
      done(null);
    }
  });
});

// Notes this reading, and divides the week between the agents and the owner with the readings of the last two weeks.
async function divide({ week, weekResetsAt, at }, limits) {
  const now = at / 1000;
  let readings = [];
  try {
    readings = readFileSync(readingsFile, 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } })
      .filter((r) => r.at > now - 14 * 86_400 && r.at < now).sort((a, b) => a.at - b.at);
  } catch { /* the first one */ }
  const reading = { at: now, week, weekResetsAt };
  if (!Number.isFinite(weekResetsAt)) return splitUse([reading], null, limits);
  appendFileSync(readingsFile, `${JSON.stringify(reading)}\n`);
  const working = readdirSync(STATE).filter((name) => /^slot-\d+$/.test(name)).flatMap((name) => {
    try {
      const file = join(STATE, name); const [owner, start] = readFileSync(file, 'utf8').split(' ');
      return start && startOf(owner) === start ? [statSync(file).mtimeMs / 1000] : [];
    } catch { return []; }
  });
  try {
    return splitUse([...readings, reading], runCosts(await readRuns(), working, now), limits);
  } catch (error) {
    return { ...splitUse([reading], null, limits), unread: error.message };
  }
}

async function readPlan() {
  const saved = savedPlan();
  if (saved) return saved;
  const reading = join(STATE, 'reading.lock');
  if (!lock(reading)) return { busy: true };
  try {
    const again = savedPlan();
    if (again) return again;
    const plan = await askReader() || { failed: true };
    plan.at = Date.now();
    if (!plan.failed) {
      const limits = readLimits();
      Object.assign(plan, await divide(plan, limits), { windowLimit: limits.window, limitsFrom: limits.source });
      save(paceFile, nextPace(load(paceFile), plan, plan.at / 1000));
      save(windowFile, nextWindowPace(load(windowFile), plan, plan.at / 1000));
    }
    save(planFile, plan);
    return plan;
  } finally {
    rmSync(reading, { force: true });
  }
}

let slot;
function takeSlot(max) {
  for (let i = 0; i < max; i++) {
    const file = join(STATE, `slot-${i}`);
    if (lock(file)) {
      slot = file;
      return true;
    }
  }
  return false;
}
process.on('exit', () => slot && rmSync(slot, { force: true }));

async function whyWait() {
  const plan = await readPlan();
  const percent = (part) => `${Math.round(part * 100)}%`;
  if (plan.failed) return 'the plan cannot be read';
  if (plan.busy) return 'the plan is being read';
  if (plan.fiveHour >= (plan.windowLimit ?? STANDARD.window)) return `the 5-hour limit is ${Math.round(plan.fiveHour * 100)}% used`;
  if (plan.agents >= plan.limit) return `the agents' share of the week is used: ${percent(plan.agents)} of ${percent(plan.limit)}, with everyone's use at ${percent(plan.week)}`;
  const ahead = aheadHours(load(paceFile), Date.now() / 1000);
  if (ahead >= AHEAD_HOLD) return `the week is ${Math.round(ahead)} hours ahead of its pace`;
  const early = aheadHours(load(windowFile), Date.now() / 1000);
  if (early >= WINDOW_HOLD) return `the 5-hour limit is ${Math.round(early * 60)} minutes ahead of its pace`;
  return takeSlot(plan.fiveHour >= ONE_AT_A_TIME || ahead >= AHEAD_SLOWER || early >= WINDOW_SLOWER ? 1 : MAX_RUNNING) ? null : 'other agents are working';
}

// Paperclip wakes an agent when a blocked task is given to it. That would use the plan for nothing.
async function waitsForAnotherTask() {
  const { PAPERCLIP_TASK_ID: task, PAPERCLIP_API_KEY: key, PAPERCLIP_API_URL: url } = env;
  if (!task || !key || !url) return false;
  try {
    const answer = await fetch(`${url}/api/issues/${task}`, {
      headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000),
    });
    const { blockedBy = [] } = await answer.json();
    return blockedBy.some((other) => !['done', 'cancelled'].includes(other.status));
  } catch {
    return false;
  }
}

if (env.ANTHROPIC_API_KEY) {
  say('an API key is set. This company runs on the Claude plan only, so nothing was started.');
  process.exit(78);
}

if (args.includes('-p') || args.includes('--print')) {
  if (await waitsForAnotherTask()) {
    console.log(JSON.stringify({
      type: 'result', subtype: 'success', is_error: false, session_id: '', total_cost_usd: 0,
      result: 'Not started: this task waits for another task.', usage: { input_tokens: 0, output_tokens: 0 },
    }));
    process.exit(0);
  }
  mkdirSync(STATE, { recursive: true });
  let told;
  for (let why; (why = await whyWait()); await sleep(POLL_MS)) {
    if (why !== told) say(`waiting: ${why}`);
    told = why;
  }
}

const child = spawn(CLAUDE, args, { stdio: 'inherit' });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
child.on('error', (error) => { say(error.message); process.exit(127); });
child.on('exit', (code, signal) => process.exit(code ?? (signal === 'SIGINT' ? 130 : 143)));
