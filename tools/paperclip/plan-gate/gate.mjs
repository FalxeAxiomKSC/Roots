#!/usr/bin/env node
// Stands in front of `claude` when Paperclip wakes an agent. Set it as the agent's `command`.
// It starts claude only when the Claude plan has room, a few at a time, and otherwise keeps
// the wake waiting, so no wake is lost. If the plan cannot be read, nothing starts.
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
// Paperclip hands its whole environment to every run. With these an agent could pass for any other, so they stop here.
for (const name of ['BETTER_AUTH_SECRET', 'PAPERCLIP_AGENT_JWT_SECRET', 'PAPERCLIP_SECRETS_MASTER_KEY']) delete env[name];
const CLAUDE = env.ROOTS_CLAUDE || 'claude';
const STATE = env.ROOTS_STATE_DIR || join(homedir(), '.roots-plan-gate');
// The program that prints how full the plan is, and what it is started with.
const READER = env.ROOTS_PLAN_READER
  ? [env.ROOTS_PLAN_READER]
  : ['python3', fileURLToPath(new URL('../../usage-guard/usage_check.py', import.meta.url))];
const HOLD_FIVE_HOUR = 0.75; // no new work from here, so work under way can end below 90%
const HOLD_WEEK = 0.85;
const ONE_AT_A_TIME = 0.6;
// The week's share is spread evenly over its seven days. This is how far ahead of that the week may run.
const AHEAD_SLOWER = 0.02;
const AHEAD_HOLD = 0.1;
const WEEK_S = 7 * 86_400;
const MAX_RUNNING = Number(env.ROOTS_MAX_RUNNING || 3);
const RETRY_MS = 60_000; // after a reading that failed
const FRESH_MS = Number(env.ROOTS_FRESH_MS || 5 * 60_000);
const POLL_MS = Number(env.ROOTS_POLL_MS || 15_000);
const READ_TIMEOUT_MS = 90_000;

const args = process.argv.slice(2);
const say = (text) => console.error(`[plan gate] ${text}`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const planFile = join(STATE, 'plan.json');

function savedPlan() {
  try {
    const plan = JSON.parse(readFileSync(planFile, 'utf8'));
    return Date.now() - plan.at < (plan.failed ? RETRY_MS : FRESH_MS) ? plan : null;
  } catch {
    return null;
  }
}

// A lock is a file holding the owner's process id. A dead owner's lock is cleared.
function lock(file) {
  try {
    writeFileSync(file, String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    try {
      const owner = Number(readFileSync(file, 'utf8'));
      // An empty file belongs to a process that is writing it right now, unless it is old.
      if (!owner && Date.now() - statSync(file).mtimeMs < 5_000) return false;
      if (owner) process.kill(owner, 0);
      else rmSync(file, { force: true });
    } catch (error) {
      if (error.code === 'ESRCH') rmSync(file, { force: true });
    }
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
    writeFileSync(`${planFile}.new`, JSON.stringify(plan));
    renameSync(`${planFile}.new`, planFile);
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

// How much of the week an even pace would have used by now; null if that cannot be known.
function evenPace({ weekResetsAt }) {
  const left = weekResetsAt - Date.now() / 1000;
  return left > 0 && left <= WEEK_S ? HOLD_WEEK * (1 - left / WEEK_S) : null;
}

async function whyWait() {
  const plan = await readPlan();
  if (plan.failed) return 'the plan cannot be read';
  if (plan.busy) return 'the plan is being read';
  if (plan.fiveHour >= HOLD_FIVE_HOUR) return `the 5-hour limit is ${Math.round(plan.fiveHour * 100)}% used`;
  if (plan.week >= HOLD_WEEK) return `the weekly limit is ${Math.round(plan.week * 100)}% used`;
  const pace = evenPace(plan);
  const ahead = pace === null ? 0 : plan.week - pace;
  if (ahead >= AHEAD_HOLD) {
    return `${Math.round(plan.week * 100)}% of the week is used, and an even pace is ${Math.round(pace * 100)}%`;
  }
  return takeSlot(plan.fiveHour >= ONE_AT_A_TIME || ahead >= AHEAD_SLOWER ? 1 : MAX_RUNNING) ? null : 'other agents are working';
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
