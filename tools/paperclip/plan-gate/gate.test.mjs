import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GATE = new URL('./gate.mjs', import.meta.url).pathname;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// A stand-in for claude notes when it starts and ends; a stand-in reader prints a plan reading.
function setup({ fiveHour = 0.1, week = 0.2, reader = true, workMs = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-'));
  const claude = join(dir, 'claude.mjs');
  writeFileSync(claude, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
if (process.env.SHOW_ENV) console.log(JSON.stringify(process.env));
let text = ''; if (process.argv.includes('-p')) for await (const part of process.stdin) text += part;
appendFileSync('${dir}/ran', 'start ' + text + '\\n');
await new Promise((done) => setTimeout(done, ${workMs}));
appendFileSync('${dir}/ran', 'end\\n'); process.exit(Number(process.env.EXIT_WITH || 0));
`, { mode: 0o755 });
  const readerFile = join(dir, 'reader.mjs');
  writeFileSync(readerFile, `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
appendFileSync('${dir}/reads', 'x'); appendFileSync('${dir}/reader-env', JSON.stringify(process.env)); process.stdout.write(readFileSync('${dir}/now', 'utf8'));
`, { mode: 0o755 });
  const now = (five, wk = week, weekResetsAt, resetsAt) =>
    writeFileSync(join(dir, 'now'), JSON.stringify({ fiveHour: five, week: wk, weekResetsAt, resetsAt }));
  now(fiveHour);
  mkdirSync(join(dir, 'state'));
  const env = {
    PATH: process.env.PATH, ROOTS_CLAUDE: claude, ROOTS_STATE_DIR: join(dir, 'state'),
    ROOTS_PLAN_READER: reader ? readerFile : join(dir, 'missing'), ROOTS_RUNS: join(dir, 'runs.json'), ROOTS_POLL_MS: '100', ROOTS_FRESH_MS: '50',
  };
  const run = (args = ['-p'], extra = {}, input = 'hello') => {
    const child = spawn(process.execPath, [GATE, ...args], { env: { ...env, ...extra } });
    child.said = ''; child.out = '';
    child.stderr.on('data', (d) => { child.said += d; });
    child.stdout.on('data', (d) => { child.out += d; });
    child.code = new Promise((done) => child.on('close', done));
    child.stdin.on('error', () => {}); child.stdin.end(input);
    return child;
  };
  const past = (readings, runs) => {
    writeFileSync(join(dir, 'state', 'readings.jsonl'), readings.map((r) => JSON.stringify(r)).join('\n') + '\n');
    writeFileSync(join(dir, 'runs.json'), JSON.stringify(runs));
  };
  const ran = () => (existsSync(join(dir, 'ran')) ? readFileSync(join(dir, 'ran'), 'utf8') : '');
  const reads = () => (existsSync(join(dir, 'reads')) ? readFileSync(join(dir, 'reads'), 'utf8').length : 0);
  const readerSaw = () => readFileSync(join(dir, 'reader-env'), 'utf8');
  const leave = (name, text) => writeFileSync(join(dir, 'state', name), text);
  return { run, past, ran, reads, now, readerSaw, leave, state: join(dir, 'state') };
}

test('with room, claude runs with its input and its exit code comes back', async () => {
  const t = setup();
  assert.equal(await t.run(['-p'], { EXIT_WITH: '3' }).code, 3);
  assert.match(t.ran(), /start hello/);
});

for (const [name, five, week] of [['five-hour window', 0.75, 0.1], ['week', 0.1, 0.85]]) {
  test(`a full ${name} holds the wake, and it goes on by itself when there is room`, async () => {
    const t = setup({ fiveHour: five, week });
    const child = t.run();
    await wait(700);
    assert.equal(t.ran(), '');
    assert.match(child.said, /waiting/);
    t.now(0.1, 0.1);
    assert.equal(await child.code, 0);
    assert.match(t.ran(), /start hello/);
  });
}

test('when the plan cannot be read, nothing starts', async () => {
  const t = setup({ reader: false });
  const child = t.run();
  await wait(600);
  assert.equal(t.ran(), '');
  assert.match(child.said, /cannot be read/);
  child.kill(); await child.code;
});

test('a held wake can be cancelled', async () => {
  const t = setup({ fiveHour: 0.9 });
  const child = t.run();
  await wait(500);
  child.kill('SIGTERM');
  assert.notEqual(await child.code, 0);
  assert.equal(t.ran(), '');
});

test('an API key is refused', async () => {
  const t = setup();
  const child = t.run(['-p'], { ANTHROPIC_API_KEY: 'not-a-real-key' });
  assert.equal(await child.code, 78);
  assert.equal(t.ran(), '');
});

const most = (text) => {
  let on = 0; let top = 0;
  for (const line of text.split('\n')) { if (line.startsWith('start')) top = Math.max(top, ++on); if (line === 'end') on--; }
  return top;
};
test('at most three run together', async () => {
  const t = setup({ workMs: 300 });
  await Promise.all(Array.from({ length: 7 }, () => t.run().code));
  assert.equal(t.ran().match(/end/g).length, 7);
  assert.equal(most(t.ran()), 3);
});
test('from 60% used, one runs at a time', async () => {
  const t = setup({ fiveHour: 0.6, workMs: 150 });
  await Promise.all(Array.from({ length: 3 }, () => t.run().code));
  assert.equal(most(t.ran()), 1);
});

test('a reading is shared, not asked for by every wake', async () => {
  const t = setup();
  await Promise.all(Array.from({ length: 5 }, () => t.run(['-p'], { ROOTS_FRESH_MS: '60000' }).code));
  assert.equal(t.reads(), 1);
});

test('a task that waits for another task is not started', async () => {
  const t = setup();
  const server = createServer((_, res) => res.end(JSON.stringify({ blockedBy: [{ status: 'in_progress' }] })));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const child = t.run(['-p'], {
    PAPERCLIP_TASK_ID: 'x', PAPERCLIP_API_KEY: 'k', PAPERCLIP_API_URL: `http://127.0.0.1:${server.address().port}`,
  });
  assert.equal(await child.code, 0);
  assert.equal(t.ran(), '');
  assert.match(JSON.parse(child.out).result, /waits for another/);
  server.close();
});

test('questions such as --version pass straight through', async () => {
  const t = setup({ fiveHour: 0.99 });
  assert.equal(await t.run(['--version']).code, 0);
  assert.equal(t.reads(), 0);
});

test('its own plan reader works when no other reader is set', async () => {
  const t = setup();
  const bin = mkdtempSync(join(tmpdir(), 'gate-bin-'));
  const reply = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: {
    five_hour: { utilization: 0.1, resetsAt: 1 }, seven_day: { utilization: 0.2 } } } });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho '${reply}'\n`, { mode: 0o755 });
  const child = t.run(['-p'], { ROOTS_PLAN_READER: '', PATH: `${bin}:${process.env.PATH}` });
  const code = await Promise.race([child.code, wait(8000).then(() => 'still waiting')]);
  child.kill();
  assert.equal(code, 0);
  assert.match(t.ran(), /start hello/);
});

test('when the plan cannot be read, waiting agents do not keep asking', async () => {
  const t = setup();
  t.now(null);
  const waiting = [t.run(), t.run(), t.run()];
  await wait(1200);
  waiting.forEach((child) => child.kill());
  await Promise.all(waiting.map((child) => child.code));
  assert.equal(t.reads(), 1);
});

// 45 hours to go and 30 points left: with 1 spare hour, a point has to last 1.5 hours.
const reset = Date.now() / 1000 + 45 * 3600;
for (const [points, said, together] of [[5, /ahead of its pace/, null], [3, /^$/, false], [1, /^$/, true]]) {
  test(`${points} points used at once: ${together === null ? 'the next wake waits' : together ? 'agents work together' : 'one at a time'}`, async () => {
    const t = setup({ workMs: 500 });
    t.now(0.1, 0.55 - points / 100, reset);
    assert.equal(await t.run().code, 0);
    await wait(60);
    t.now(0.1, 0.55, reset);
    const two = [t.run(), t.run()];
    if (together === null) {
      await wait(700);
      assert.equal(t.ran().match(/start/g).length, 1);
      two.forEach((child) => child.kill());
    }
    await Promise.all(two.map((child) => child.code));
    assert.match(two[0].said.replace(/.*other agents are working\n|.*being read\n/g, ''), said);
    if (together !== null) assert.equal(/start hello\nstart hello/.test(t.ran()), together);
  });
}
// The agents used 5 points at night, alone. Since then only the owner used the plan.
for (const [owner, week, waits] of [
  ['8 points', 0.83, null], ['13 points, so the agents have 82 instead of 85', 0.88, null],
  ['20 points, so everyone together is at the limit', 0.95, /share of the week is used/],
]) {
  test(`the owner used ${owner}: ${waits ? 'agents wait' : 'agents go on'}`, async () => {
    const t = setup(); const now = Date.now() / 1000; const weekResetsAt = now + 20 * 3600;
    t.past([{ at: now - 72_000, week: 0.7, weekResetsAt }, { at: now - 54_000, week: 0.75, weekResetsAt }], [{ session: 'a', end: now - 54_000, seconds: 18_000, cost: 50 }]);
    t.now(0.1, week, weekResetsAt);
    const child = t.run();
    if (waits) { await wait(600); child.kill(); await child.code; assert.equal(t.ran(), ''); assert.match(child.said, waits); }
    else {
      const late = setTimeout(() => child.kill('SIGKILL'), 5000);
      assert.equal(await child.code, 0, child.said);
      clearTimeout(late);
    }
    const plan = JSON.parse(readFileSync(join(t.state, 'plan.json'), 'utf8'));
    assert.ok(Math.abs(plan.agents - 0.75) < 0.012, `${plan.agents}`);
    assert.equal(readFileSync(join(t.state, 'readings.jsonl'), 'utf8').trim().split('\n').length >= 3, true);
  });
}
test('a marker left by a restart is not taken for an agent at work', async () => {
  const t = setup(); const now = Date.now() / 1000; const weekResetsAt = now + 20 * 3600;
  t.past([{ at: now - 72_000, week: 0.7, weekResetsAt }, { at: now - 54_000, week: 0.75, weekResetsAt }], [{ session: 'a', end: now - 54_000, seconds: 18_000, cost: 50 }]);
  t.leave('slot-2', `${process.pid} 1`);
  utimesSync(join(t.state, 'slot-2'), now - 50_000, now - 50_000);
  t.now(0.1, 0.8, weekResetsAt);
  assert.equal(await t.run().code, 0);
  assert.ok(JSON.parse(readFileSync(join(t.state, 'plan.json'), 'utf8')).agents < 0.77);
});
test('when the runs cannot be read, all use counts as the agents\' own', async () => {
  const t = setup();
  t.now(0.1, 0.85, Date.now() / 1000 + 20 * 3600);
  const child = t.run();
  await wait(600); child.kill(); await child.code;
  assert.equal(t.ran(), '');
  assert.match(child.said, /share of the week is used/);
});

// 3 hours of the window to go and 40 points left to 75%: a point has to last about 4 minutes.
for (const [points, said, together] of [[10, /5-hour limit is \d+ minutes ahead of its pace/, null], [5, /^$/, false], [1, /^$/, true]]) {
  test(`${points} points of the 5-hour window used at once: ${together === null ? 'the next wake waits' : together ? 'agents work together' : 'one at a time'}`, async () => {
    const t = setup({ workMs: 500 }); const now = Date.now() / 1000;
    writeFileSync(join(t.state, 'window-pace.json'), JSON.stringify({ used: 0.35 - points / 100, resetsAt: now + 3 * 3600, earnedAt: now }));
    t.now(0.35, 0.2, undefined, now + 3 * 3600);
    const two = [t.run(), t.run()];
    if (together === null) {
      await wait(700);
      assert.equal(t.ran(), '');
      two.forEach((child) => child.kill());
    }
    await Promise.all(two.map((child) => child.code));
    assert.match(two[0].said.replace(/.*other agents are working\n|.*being read\n/g, ''), said);
    if (together !== null) assert.equal(/start hello\nstart hello/.test(t.ran()), together);
  });
}
test('a week that has just begun, or whose reset is unknown or past, does not hold anyone', async () => {
  for (const [week, reset] of [[0.05, Date.now() / 1000 + 6.99 * 86_400], [0.8, undefined], [0.8, 1000]]) {
    const t = setup();
    t.now(0.1, week, reset);
    assert.equal(await t.run().code, 0);
  }
});

test("neither claude nor the plan reader receives the server's secrets, and the agent keeps its own key", async () => {
  const t = setup();
  const secrets = { BETTER_AUTH_SECRET: 'hidden-1', PAPERCLIP_AGENT_JWT_SECRET: 'hidden-2', PAPERCLIP_SECRETS_MASTER_KEY: 'hidden-3' };
  for (const args of [['-p'], ['--version']]) {
    const child = t.run(args, { ...secrets, PAPERCLIP_API_KEY: 'own-key', SHOW_ENV: '1' });
    assert.equal(await child.code, 0);
    assert.match(child.out, /own-key/);
    assert.doesNotMatch(child.out, /hidden/);
  }
  assert.doesNotMatch(t.readerSaw(), /hidden/);
});

// After a restart process numbers begin again, so an old marker can name a process that is alive but never took it.
for (const [form, text] of [['number', `${process.pid}`], ['number and start', `${process.pid} 1`]]) {
  test(`markers left by a restart do not hold anyone back (${form})`, async () => {
    const t = setup();
    for (const name of ['slot-0', 'slot-1', 'slot-2', 'reading.lock']) t.leave(name, text);
    const child = t.run();
    const late = setTimeout(() => child.kill('SIGKILL'), 3000);
    assert.equal(await child.code, 0, child.said);
    clearTimeout(late);
  });
}
test('why.mjs tells left-over markers from agents at work', async () => {
  const t = setup({ workMs: 1500 });
  const child = t.run();
  await wait(700);
  t.leave('slot-1', `${process.pid}`);
  const told = spawnSync(process.execPath, [new URL('./why.mjs', import.meta.url).pathname], { env: { ROOTS_STATE_DIR: t.state }, encoding: 'utf8' }).stdout;
  assert.match(told, /5-hour limit 10%, week 20%/);
  assert.match(told, /Minutes ahead of the 5-hour window's pace: 0 /);
  assert.match(told, /Places taken by agents at work: 1/);
  assert.match(told, /Places blocked by left-over markers: 1/);
  await child.code;
});

// The owner's own numbers, from the file the usage panel writes.
const shares = (t, week, fiveHour, total = 95) => {
  const file = join(t.state, 'shares.json');
  writeFileSync(file, JSON.stringify({ total, shares: { roots: { week, fiveHour } } }));
  return { ROOTS_SHARES: file };
};
for (const [name, five, week, set, said] of [
  ['the week set below what is used', 0.1, 0.4, [35, 75], /share of the week is used: 40% of 35%/],
  ['the 5-hour stop set below what is used', 0.4, 0.1, [85, 40], /5-hour limit is 40% used/],
]) {
  test(`${name}: nothing starts until the owner gives more`, async () => {
    const t = setup({ fiveHour: five, week });
    const child = t.run(['-p'], shares(t, ...set));
    await wait(700);
    assert.equal(t.ran(), '');
    assert.match(child.said, said);
    shares(t, 85, 75);
    assert.equal(await child.code, 0);
  });
}
test('the owner can give more than the standard', async () => {
  const t = setup({ fiveHour: 0.8, week: 0.88 });
  assert.equal(await t.run(['-p'], shares(t, 90, 90)).code, 0);
});
