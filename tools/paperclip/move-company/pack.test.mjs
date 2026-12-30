import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pack } from './pack.mjs';

const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8' });
function patchFrom(dir, name, text) {
  writeFileSync(join(dir, name), text); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', `add ${name}`);
  return git(dir, 'format-patch', '-1', '--stdout');
}
function board({ damage = false } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'pack-')); const src = join(work, 'src'); mkdirSync(src);
  writeFileSync(join(src, 'a.txt'), 'a\n');
  writeFileSync(join(src, '.gitignore'), 'data/\n'); mkdirSync(join(src, 'data')); writeFileSync(join(src, 'data', 'plan.js'), 'plan\n');
  execFileSync('tar', ['cJf', join(work, 'c.txz'), '-C', src, '.']);
  const raw = readFileSync(join(work, 'c.txz')); const text = raw.toString('base64'); const half = text.length >> 1;
  const sha256 = damage ? 'x' : createHash('sha256').update(raw).digest('hex');
  git(src, 'init', '-qb', 'main'); git(src, 'add', '-A'); git(src, 'commit', '-qm', 'base');
  const one = patchFrom(src, 'b.txt', 'b\n'); const two = patchFrom(src, 'c.txt', 'c\n'); const three = patchFrom(src, 'd.txt', 'd\n');
  const from = join(work, 'export'); mkdirSync(from);
  const put = (name, docs) => writeFileSync(join(from, `${name}.jsonl`), docs.map((d) => JSON.stringify(d)).join('\n'));
  put('code', [{ id: 'yard', data: { product: 'yard' } }, { id: 'yard-2', data: { part: 2, of: 2, sha256, data: text.slice(half) } }, { id: 'yard-1', data: { part: 1, of: 2, sha256, data: text.slice(0, half) } }]);
  put('patches', [
    { id: 'late', data: { product: 'yard', state: 'accepted', at: '2026-01-02', text: two } },
    { id: 'early', data: { product: 'yard', state: 'accepted', at: '2026-01-01', text: one } },
    { id: 'waiting', data: { product: 'yard', state: 'ready', at: '2026-01-03', text: three, task: 't9' } },
    { id: 'website', data: { state: 'accepted', at: '2026-01-01', text: 'not for this product' } },
  ]);
  put('pages', [{ id: 'p', data: { url: 'https://plants.example/x', at: '2026-01-01T00:00:00Z', status: 200, text: 'oak' } }]);
  put('limits', [{ id: 'l', data: { host: 'plants.example', stops: 3, stoppedUntil: '2099-01-01T00:00:00Z', why: 'It refused us.', day: '2026-01-01', count: 2 } }]);
  put('findings', [{ id: 'f1', data: { title: 'Rain gardens', what: 'They soak.', soWhat: 'Build them.', sources: ['https://s.example'], confidence: 'high', at: '2026-01-01' } }]);
  put('feed', [{ id: 'm2', data: { at: '2026-01-02', from: 'Lead', to: 'You', text: 'Second' } }, { id: 'm1', data: { at: '2026-01-01', from: 'You', to: 'Lead', text: 'First' } }]);
  put('asks', [{ id: 'q', data: { at: '2026-01-01', from: 'Lead', question: 'May we?', answer: 'Yes', status: 'answered' } }]);
  put('control', [{ id: 'compass', data: { text: 'Go native.' } }, { id: 'goal', data: { text: 'Grow yards.' } }]);
  return { from, to: join(work, 'company') };
}

test('the code is one repository: the base, the approved patches in order, and no address to push to', () => {
  const b = board(); pack(b.from, b.to, 'yard');
  const repo = join(b.to, 'yard');
  assert.deepEqual(git(repo, 'log', '--format=%s', '--reverse', 'main').trim().split('\n'), ['base', 'add b.txt', 'add c.txt']);
  assert.equal(git(repo, 'remote').trim(), '');
  assert.equal(git(repo, 'status', '--porcelain').trim(), '');
});
test('work that waits for review gets its own branch', () => {
  const b = board(); pack(b.from, b.to, 'yard');
  assert.equal(git(join(b.to, 'yard'), 'log', '-1', '--format=%s', 'waiting/waiting').trim(), 'add d.txt');
});
test('damaged code is refused', () => {
  const b = board({ damage: true });
  assert.throws(() => pack(b.from, b.to, 'yard'), /damaged/);
});
test('an existing company folder is never written over', () => {
  const b = board(); mkdirSync(b.to);
  assert.throws(() => pack(b.from, b.to, 'yard'), /exists/);
});
test('saved pages and resting sites carry over in the form the way out reads', async () => {
  const b = board(); pack(b.from, b.to, 'yard');
  const { createReader } = await import('../way-out/way-out.mjs');
  const read = createReader({ sources: ['plants.example'], folder: join(b.to, 'way-out'), now: () => Date.parse('2026-01-05'), visit: () => assert.fail('no visit expected') });
  assert.equal((await read('https://plants.example/x')).text, 'oak');
  assert.equal((await read('https://plants.example/new')).outcome, 'stopped');
});
test('messages, answers, findings, compass and goal can be read as plain text', () => {
  const b = board(); pack(b.from, b.to, 'yard');
  const text = (name) => readFileSync(join(b.to, name), 'utf8');
  assert.match(text('board-history/messages.md'), /You to Lead[^]*First[^]*Lead to You[^]*Second/);
  assert.match(text('board-history/questions.md'), /May we\?[^]*Yes/);
  assert.match(text('findings/f1.md'), /Rain gardens[^]*Build them[^]*s\.example/);
  assert.match(text('COMPASS.md'), /Go native/); assert.match(text('GOAL.md'), /Grow yards/);
  assert.ok(existsSync(join(b.to, 'work')));
});

test('a file the product needs is kept although its ignore list names it', () => {
  const b = board(); pack(b.from, b.to, 'yard');
  assert.match(git(join(b.to, 'yard'), 'ls-files'), /data\/plan\.js/);
});
