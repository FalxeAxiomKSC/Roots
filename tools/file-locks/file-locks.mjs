#!/usr/bin/env node
// Stops two agents from editing the same file at once. Runs as a Claude Code hook.
// See README.md for setup and rules.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

const TTL_MS = Number(process.env.FILE_LOCKS_TTL_MINUTES || 120) * 60_000;
const RULES_FILE = '.claude/file-locks.json';
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

class Refusal extends Error {}

function git(cwd, ...args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  if (r.error) throw r.error;
  return r;
}

/** Resolves symlinks and "..", also for a path whose last parts do not exist yet. */
function canonical(path) {
  const missing = [];
  for (let p = resolve(path); ; p = dirname(p)) {
    if (existsSync(p)) return join(realpathSync(p), ...missing);
    missing.unshift(basename(p));
  }
}

function repoOf(path) {
  let dir = path;
  while (!existsSync(dir) || !statSync(dir).isDirectory()) dir = dirname(dir);
  const r = git(dir, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir');
  if (r.status !== 0) {
    if (/not a git repository|must be run in a work tree/.test(r.stderr)) return null;
    throw new Refusal(`git could not read the repository: ${r.stderr.trim()}`);
  }
  const [root, common] = r.stdout.trim().split('\n');
  const store = join(common, 'file-locks');
  mkdirSync(store, { recursive: true });
  return { root, store };
}

const relPath = (repo, path) => relative(repo.root, path).split(sep).join('/');

// Each file has numbered lock records; the highest number is the current one. A record is
// created with link(), which only one process can win, so a takeover needs no delete step.
const prefixOf = (file) => createHash('sha256').update(file).digest('hex').slice(0, 32);

function newest(repo, prefix) {
  const gens = readdirSync(repo.store).filter((f) => f.startsWith(prefix) && f.endsWith('.json')).sort();
  return gens.length ? { name: gens.at(-1), gen: Number(gens.at(-1).slice(33, 43)), older: gens.slice(0, -1) } : null;
}

function currentLock(repo, prefix) {
  for (;;) {
    const top = newest(repo, prefix);
    if (!top) return null;
    const path = join(repo.store, top.name);
    try {
      return { ...JSON.parse(readFileSync(path, 'utf8')), gen: top.gen, path, touchedAt: statSync(path).mtimeMs };
    } catch (e) {
      if (e.code !== 'ENOENT') throw e; // replaced while we were reading it
    }
  }
}

function writeLock(repo, file, gen, owner) {
  const prefix = prefixOf(file);
  const name = `${prefix}.${String(gen).padStart(10, '0')}.json`;
  const tmp = join(repo.store, `${randomUUID()}.tmp`);
  writeFileSync(tmp, JSON.stringify({ file, owner, root: repo.root }));
  try {
    linkSync(tmp, join(repo.store, name));
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  } finally {
    rmSync(tmp, { force: true });
  }
  const top = newest(repo, prefix);
  if (top.name !== name) return false;
  for (const old of top.older) rmSync(join(repo.store, old), { force: true });
  return true;
}

function isDirty(root, file) {
  if (!existsSync(root)) return false;
  const r = git(root, 'status', '--porcelain', '-uall', '--', `:(literal)${file}`);
  return r.status !== 0 || r.stdout !== '';
}

/** Returns null when `me` now holds the file, or the lock that is in the way. */
function claim(repo, file, me) {
  for (;;) {
    const lock = currentLock(repo, prefixOf(file));
    const age = lock ? Date.now() - lock.touchedAt : 0;
    if (lock?.owner && lock.owner !== me) {
      if (age < TTL_MS) return lock;
      if (isDirty(lock.root, file)) return { ...lock, abandoned: true };
    }
    // Refreshing in place is only safe while no one else could consider the lock expired.
    if (lock?.owner === me && lock.root === repo.root && age < TTL_MS / 2) {
      try { utimesSync(lock.path, new Date(), new Date()); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (currentLock(repo, prefixOf(file))?.gen === lock.gen) return null;
      continue;
    }
    if (writeLock(repo, file, (lock?.gen ?? 0) + 1, me)) return null;
  }
}

const liveLocks = (repo) =>
  [...new Set(readdirSync(repo.store).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, 32)))]
    .map((p) => currentLock(repo, p)).filter((l) => l?.owner);

const logCollision = (repo, e) =>
  appendFileSync(join(repo.store, 'collisions.log'), JSON.stringify({ at: new Date().toISOString(), ...e }) + '\n');

function rulesFor(repo) {
  let text;
  try { text = readFileSync(join(repo.root, RULES_FILE), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { leads: [], leadOnly: [] };
    throw e;
  }
  try { return { leads: [], leadOnly: [], ...JSON.parse(text) }; } catch {
    throw new Refusal(`${RULES_FILE} is not valid JSON, so edits are paused until it is fixed.`);
  }
}

/** Supports "*" within a folder and "**" across folders. */
function matches(glob, file) {
  const re = glob.split(/(\*\*\/|\*\*|\*)/).map((p) =>
    p === '**/' ? '(?:.*/)?' : p === '**' ? '.*' : p === '*' ? '[^/]*' : p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('');
  return new RegExp(`^${re}$`).test(file);
}

const agentOf = (input) => process.env.PAPERCLIP_AGENT_ID || input.agent_id || input.session_id;

function beforeEdit(input, me) {
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (!target) throw new Refusal('The edit did not say which file it changes.');
  const path = canonical(resolve(input.cwd, target));
  const repo = repoOf(path);
  if (!repo) return;
  const file = relPath(repo, path);
  const rules = rulesFor(repo);
  if (!rules.leads.includes(me) && [RULES_FILE, ...rules.leadOnly].some((g) => matches(g, file))) {
    logCollision(repo, { kind: 'lead-only', file, by: me, holder: null });
    throw new Refusal(`${file} may only be changed by the lead. Ask the lead to make this change.`);
  }
  const held = claim(repo, file, me);
  if (!held) return;
  logCollision(repo, { kind: 'blocked', file, by: me, holder: held.owner });
  throw new Refusal(held.abandoned
    ? `${file} has uncommitted work left by ${held.owner}. Ask the lead to commit or discard it; do not overwrite it.`
    : `${file} is being changed by ${held.owner}. Work on something else, or message them and wait. Do not change it another way.`);
}

/** Size and modified time of every uncommitted or held file in this checkout. */
function snapshot(repo) {
  const changed = git(repo.root, 'status', '--porcelain', '-z', '-uall', '--no-renames').stdout
    .split('\0').filter(Boolean).map((l) => l.slice(3));
  const held = liveLocks(repo).filter((l) => l.root === repo.root).map((l) => l.file);
  return Object.fromEntries([...new Set([...changed, ...held])].map((f) => {
    try { const s = statSync(join(repo.root, f)); return [f, `${s.size}:${s.mtimeMs}`]; } catch { return [f, 'missing']; }
  }));
}

const snapshotPath = (repo, input) =>
  join(repo.store, `cmd-${createHash('sha256').update(String(input.tool_use_id)).digest('hex').slice(0, 16)}.snap`);

function beforeCommand(input) {
  const repo = repoOf(canonical(input.cwd));
  if (repo) writeFileSync(snapshotPath(repo, input), JSON.stringify({ at: Date.now(), files: snapshot(repo) }));
}

function afterCommand(input, me) {
  const repo = repoOf(canonical(input.cwd));
  if (!repo) return;
  const path = snapshotPath(repo, input);
  if (!existsSync(path)) return;
  const before = JSON.parse(readFileSync(path, 'utf8'));
  rmSync(path, { force: true });
  const hit = [];
  for (const [file, state] of Object.entries(snapshot(repo))) {
    if (before.files[file] === state) continue;
    const held = claim(repo, file, me);
    // If the holder was also editing meanwhile, the change may well be theirs.
    if (!held || held.touchedAt >= before.at) continue;
    logCollision(repo, { kind: 'terminal', file, by: me, holder: held.owner });
    hit.push(`${file} (held by ${held.owner})`);
  }
  if (hit.length) throw new Refusal(`That command changed files another agent is working on: ${hit.join(', ')}. Tell them now, and do not commit those files.`);
}

function release(repo, lock) {
  writeLock({ ...repo, root: lock.root }, lock.file, lock.gen + 1, null);
}

function afterTurn(input, me) {
  const repo = repoOf(canonical(input.cwd));
  if (!repo) return;
  for (const lock of liveLocks(repo)) if (lock.owner === me && !isDirty(lock.root, lock.file)) release(repo, lock);
}

function runHook(input) {
  const me = agentOf(input);
  if (!me) throw new Refusal('The hook input did not say which agent is acting.');
  const event = input.hook_event_name;
  if (EDIT_TOOLS.has(input.tool_name)) {
    if (event === 'PreToolUse') beforeEdit(input, me);
  } else if (input.tool_name === 'Bash') {
    if (event === 'PreToolUse') beforeCommand(input);
    if (event === 'PostToolUse' || event === 'PostToolUseFailure') afterCommand(input, me);
  } else if (['Stop', 'SubagentStop', 'SessionEnd'].includes(event)) afterTurn(input, me);
}

function status(repo) {
  const log = join(repo.store, 'collisions.log');
  return {
    locks: liveLocks(repo).map((l) => ({ file: l.file, owner: l.owner, root: l.root, lastEdit: new Date(l.touchedAt).toISOString() })),
    collisions: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').slice(-200).map((l) => JSON.parse(l)) : [],
  };
}

const [command, arg] = process.argv.slice(2);
try {
  if (command === 'hook') runHook(JSON.parse(readFileSync(0, 'utf8')));
  else if (command === 'status' || (command === 'release' && arg)) {
    const repo = repoOf(canonical(process.cwd()));
    if (!repo) throw new Refusal('Run this inside a git repository.');
    if (command === 'status') console.log(JSON.stringify(status(repo), null, 2));
    else {
      const lock = currentLock(repo, prefixOf(relPath(repo, canonical(arg))));
      if (lock?.owner) release(repo, lock);
    }
  } else throw new Refusal('Usage: file-locks.mjs hook | status | release <file>');
} catch (e) {
  // Exit code 2 blocks the tool call, so any failure here pauses the edit rather than risking an overwrite.
  console.error(e instanceof Refusal ? e.message : `File lock check failed: ${e.message}`);
  process.exitCode = 2;
}
