// Every test drives the real command in a real git repo, the way Claude Code runs it.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync, mkdirSync, rmSync, symlinkSync, utimesSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('./file-locks.mjs', import.meta.url));
let repo;
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: 'pipe' });
const put = (f, s) => writeFileSync(join(repo, f), s);

function envFor(agent, extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.PAPERCLIP_AGENT_ID;
  if (agent) env.PAPERCLIP_AGENT_ID = agent;
  return env;
}
function hook(agent, event, extra = {}, env = {}) {
  const input = { session_id: `s-${agent}`, cwd: repo, hook_event_name: event, ...extra };
  const r = spawnSync('node', [CLI, 'hook'], { input: JSON.stringify(input), encoding: 'utf8', env: envFor(agent, env) });
  return { code: r.status, err: r.stderr };
}
const edit = (agent, file, env) =>
  hook(agent, 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: file.startsWith('/') ? file : join(repo, file) } }, env);
const cli = (...a) => spawnSync('node', [CLI, ...a], { cwd: repo, encoding: 'utf8', env: envFor(null) });
const locks = () => JSON.parse(cli('status').stdout).locks;

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'locks-')));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  mkdirSync(join(repo, 'src'));
  for (const f of ['src/a.ts', 'src/b.ts', 'package.json']) put(f, 'original\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('a second agent cannot edit a held file and is told who holds it', () => {
  assert.equal(edit('cairn', 'src/a.ts').code, 0);
  const r = edit('tide', 'src/a.ts');
  assert.equal(r.code, 2);
  assert.match(r.err, /src\/a\.ts/);
  assert.match(r.err, /cairn/);
});

test('the holder can keep editing, and other files stay free', () => {
  edit('cairn', 'src/a.ts');
  assert.equal(edit('cairn', 'src/a.ts').code, 0);
  assert.equal(edit('tide', 'src/b.ts').code, 0);
});

test('finishing with uncommitted work keeps the lock; committing releases it', () => {
  edit('cairn', 'src/a.ts');
  put('src/a.ts', 'cairn work\n');
  hook('cairn', 'Stop');
  assert.equal(edit('tide', 'src/a.ts').code, 2);
  git('commit', '-qam', 'work');
  hook('cairn', 'Stop');
  assert.equal(edit('tide', 'src/a.ts').code, 0);
});

test('one agent stopping does not release another agent\'s lock', () => {
  edit('cairn', 'src/a.ts');
  hook('tide', 'Stop');
  assert.equal(edit('tide', 'src/a.ts').code, 2);
});

test('teammates in one session are told apart by agent_id', () => {
  const as = (id) => hook(null, 'PreToolUse', { session_id: 'one', agent_id: id, tool_name: 'Write', tool_input: { file_path: join(repo, 'src/a.ts') } });
  assert.equal(as('builder').code, 0);
  assert.equal(as('tester').code, 2);
});

test('the lock cannot be dodged with .. or a symlink', () => {
  symlinkSync(join(repo, 'src'), join(repo, 'alias'));
  edit('cairn', 'src/a.ts');
  assert.equal(edit('tide', `${repo}/src/../src/a.ts`).code, 2);
  assert.equal(edit('tide', 'alias/a.ts').code, 2);
  symlinkSync(join(repo, 'src/a.ts'), join(repo, 'direct.ts'));
  assert.equal(edit('tide', 'direct.ts').code, 2);
});

test('files that do not exist yet can be claimed, in folders that do not exist yet', () => {
  assert.equal(edit('cairn', 'new/deep/x.ts').code, 0);
  assert.equal(edit('tide', 'new/deep/x.ts').code, 2);
});

test('the same file in another worktree of the repo is also held', () => {
  const wt = `${repo}-wt`;
  git('worktree', 'add', '-q', '-b', 'side', wt);
  try {
    edit('cairn', 'src/a.ts');
    assert.equal(edit('tide', `${wt}/src/a.ts`).code, 2);
  } finally { rmSync(wt, { recursive: true, force: true }); }
});

test('files outside any git repo are ignored', () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'norepo-')));
  assert.equal(edit('cairn', join(d, 'x')).code, 0);
  assert.equal(edit('tide', join(d, 'x')).code, 0);
  rmSync(d, { recursive: true });
});

const race = (n, round) => Promise.all(Array.from({ length: n }, (_, i) => new Promise((done) => {
  const p = spawn('node', [CLI, 'hook'], { env: envFor(`agent-${round}-${i}`), stdio: ['pipe', 'ignore', 'ignore'] });
  p.on('close', (code) => done({ code, agent: `agent-${round}-${i}` }));
  p.stdin.end(JSON.stringify({ session_id: 'x', cwd: repo, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(repo, 'src/a.ts') } }));
})));
const ageLocks = () => {
  const dir = join(repo, '.git/file-locks');
  for (const f of readdirSync(dir)) if (f.endsWith('.json')) utimesSync(join(dir, f), 1000, 1000);
};

test('when many agents race for a file, exactly one wins', async () => {
  const r = await race(24, 0);
  const winners = r.filter((x) => x.code === 0);
  assert.equal(winners.length, 1);
  assert.equal(locks()[0].owner, winners[0].agent);
});

test('when many agents race to take over an expired lock, exactly one wins every round', async () => {
  edit('gone', 'src/a.ts');
  for (let round = 1; round <= 5; round++) {
    ageLocks();
    const winners = (await race(16, round)).filter((x) => x.code === 0);
    assert.equal(winners.length, 1, `round ${round}`);
    assert.equal(locks()[0].owner, winners[0].agent);
  }
});

test('an expired lock is not taken over while its work is uncommitted', () => {
  edit('gone', 'src/a.ts');
  put('src/a.ts', 'unsaved work\n');
  ageLocks();
  const r = edit('tide', 'src/a.ts');
  assert.equal(r.code, 2);
  assert.match(r.err, /uncommitted/);
  cli('release', 'src/a.ts');
  assert.equal(edit('tide', 'src/a.ts').code, 0);
});

test('lead-only files are refused to everyone but the leads, including the rules file', () => {
  mkdirSync(join(repo, '.claude'));
  put('.claude/file-locks.json', JSON.stringify({ leads: ['canopy'], leadOnly: ['**/package.json', 'src/shared/**'] }));
  for (const f of ['package.json', 'src/shared/deep/t.ts', '.claude/file-locks.json']) {
    assert.equal(edit('cairn', f).code, 2, f);
    assert.equal(edit('canopy', f).code, 0, f);
  }
  assert.equal(edit('cairn', 'src/a.ts').code, 0);
});

test('a broken rules file blocks edits instead of silently dropping the rules', () => {
  mkdirSync(join(repo, '.claude'));
  put('.claude/file-locks.json', '{ nope');
  const r = edit('cairn', 'src/a.ts');
  assert.equal(r.code, 2);
  assert.match(r.err, /file-locks\.json/);
});

test('unreadable hook input blocks the edit', () => {
  const r = spawnSync('node', [CLI, 'hook'], { input: 'garbage', encoding: 'utf8', env: envFor('cairn') });
  assert.equal(r.status, 2);
});

const bash = (agent, id, during) => {
  hook(agent, 'PreToolUse', { tool_name: 'Bash', tool_use_id: id, tool_input: { command: 'x' } });
  during();
  return hook(agent, 'PostToolUse', { tool_name: 'Bash', tool_use_id: id, tool_input: { command: 'x' } });
};

test('a terminal command that overwrites a held file is reported and logged', () => {
  edit('cairn', 'src/a.ts');
  put('src/a.ts', 'cairn work\n');
  const r = bash('tide', 't1', () => put('src/a.ts', 'overwritten\n'));
  assert.equal(r.code, 2);
  assert.match(r.err, /cairn/);
  const events = JSON.parse(cli('status').stdout).collisions;
  assert.deepEqual(events.map((e) => [e.kind, e.file, e.by, e.holder]), [['terminal', 'src/a.ts', 'tide', 'cairn']]);
});

test('a harmless terminal command is not blamed for work the holder already did', () => {
  edit('cairn', 'src/a.ts');
  put('src/a.ts', 'cairn work\n');
  assert.equal(bash('tide', 't2', () => {}).code, 0);
});

test('files changed by a terminal command become held by that agent', () => {
  assert.equal(bash('tide', 't3', () => { put('src/b.ts', 'gen\n'); put('src/new file.ts', 'gen\n'); }).code, 0);
  assert.equal(edit('cairn', 'src/b.ts').code, 2);
  assert.equal(edit('cairn', 'src/new file.ts').code, 2);
});

test('a blocked edit is logged for the feed', () => {
  edit('cairn', 'src/a.ts');
  edit('tide', 'src/a.ts');
  const [e] = JSON.parse(cli('status').stdout).collisions;
  assert.deepEqual([e.kind, e.file, e.by, e.holder], ['blocked', 'src/a.ts', 'tide', 'cairn']);
});

test('if git refuses to read the repo, edits are blocked instead of going unprotected', { skip: process.getuid?.() !== 0 && 'needs root to change ownership' }, () => {
  execFileSync('chown', ['-R', '12345', repo]);
  const r = edit('cairn', 'src/a.ts', { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' });
  assert.equal(r.code, 2);
  assert.match(r.err, /ownership/);
});

test('the holder keeps an expired lock only if nobody else took it first', async () => {
  edit('cairn', 'src/a.ts');
  for (let i = 0; i < 5; i++) {
    ageLocks();
    const holder = locks()[0].owner;
    const go = (a) => new Promise((done) => {
      const p = spawn('node', [CLI, 'hook'], { env: envFor(a), stdio: ['pipe', 'ignore', 'ignore'] });
      p.on('close', done);
      p.stdin.end(JSON.stringify({ session_id: 'x', cwd: repo, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(repo, 'src/a.ts') } }));
    });
    const codes = await Promise.all([go(holder), ...Array.from({ length: 8 }, (_, n) => go(`thief-${i}-${n}`))]);
    assert.equal(codes.filter((c) => c === 0).length, 1);
  }
});
