import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CASES, NOW, ago, healthy } from './cases.mjs';
import { check, measure } from './checks.mjs';
import { decide, health, look, miss, newLedger, propose, VERSION } from './ledger.mjs';
import { redact } from './collect.mjs';

const HOUR = 3600_000;
const names = (snapshot) => [...new Set(check(snapshot).map((f) => f.check))];

test('a healthy company raises nothing', () => assert.deepEqual(check(healthy()), []));
for (const [name, what, fault, almost] of CASES) {
  test(`${name}: ${what}`, () => {
    const bad = healthy(); fault(bad);
    assert.deepEqual(names(bad), [name]);
    for (const f of check(bad)) assert.ok(f.id && f.text && f.metric && Number.isFinite(f.value) && f.value === measure(bad, f.metric), JSON.stringify(f));
    const fine = healthy(); almost(fine);
    assert.deepEqual(names(fine), []);
  });
}
test('what could not be read is said, never taken for healthy', () => {
  const s = healthy(); s.failed = ['runs']; s.runs = [];
  assert.ok(look(newLedger(), s).blind.some((line) => /runs/.test(line)));
  assert.equal(measure(s, 'failedRuns'), null);
});
test('nothing secret leaves the logs', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJlLWhlcmU';
  const text = redact(`key ${jwt} and ${'ab12'.repeat(16)} and sk-ant-oat01-abcdefghijk PASSWORD=hunter2 "apiKey":"zzz999" fine`);
  for (const secret of [jwt, 'ab12ab12', 'abcdefghijk', 'hunter2', 'zzz999']) assert.ok(!text.includes(secret), text);
  assert.match(text, /fine$/);
});

const overloaded = () => { const s = healthy(); CASES.find(([name]) => name === 'overload')[2](s); return s; };
const idea = (more = {}) => ({ finding: 'overload:Maker One', change: 'Move two tasks to Maker Two', why: 'Maker Two is free', undo: 'Move them back', expect: { metric: 'openTasks@Maker One', to: 3 }, checkAfterHours: 24, ...more });
const at = (hours, make = healthy) => { const s = make(); const by = hours * HOUR; return { ...s, now: NOW + by, tasks: s.tasks.map((t) => ({ ...t, completedAt: t.completedAt && t.completedAt + by, createdAt: t.createdAt + by, lastRunAt: t.lastRunAt && t.lastRunAt + by, lastCommentAt: t.lastCommentAt + by, reviewSince: t.reviewSince && t.reviewSince + by })), runs: s.runs.map((r) => ({ ...r, createdAt: r.createdAt + by, startedAt: r.startedAt + by, finishedAt: r.finishedAt + by })), routines: s.routines.map((r) => ({ ...r, nextRunAt: r.nextRunAt + by })) }; };

test('a proposal needs a finding, a measure it will move, and a way back', () => {
  const l = newLedger(); look(l, overloaded());
  for (const [bad, why] of [[{ finding: 'overload:Nobody' }, /finding/], [{ undo: '' }, /undo/], [{ expect: { metric: 'mood', to: 1 } }, /metric/], [{ expect: { metric: 'openTasks@Maker One', to: 6 } }, /better/], [{ checkAfterHours: 1 }, /checkAfterHours/]]) assert.throws(() => propose(l, idea(bad), NOW), why);
  assert.equal(propose(l, idea(), NOW).before, 5);
  assert.throws(() => propose(l, idea(), NOW), /already/);
});
test('a refused idea stays away for two weeks', () => {
  const l = newLedger(); look(l, overloaded());
  decide(l, propose(l, idea(), NOW).id, 'refused', 'not now', NOW);
  assert.throws(() => propose(l, idea(), NOW + 24 * HOUR), /refused/);
});
test('a change is judged by its own prediction once its time is up, not before', () => {
  for (const [later, result] of [[healthy, 'worked'], [overloaded, 'no effect']]) {
    const l = newLedger(); look(l, overloaded());
    const { id } = propose(l, idea(), NOW);
    decide(l, id, 'accepted', '', NOW); decide(l, id, 'done', '', NOW);
    look(l, at(10, later)); assert.equal(l.changes[0].result, undefined);
    look(l, at(25, later)); assert.equal(l.changes[0].result, result);
  }
});
test('two changes to one measure at once prove nothing, and harm elsewhere is named', () => {
  const l = newLedger(); look(l, overloaded());
  const a = propose(l, idea(), NOW); decide(l, a.id, 'accepted', '', NOW); decide(l, a.id, 'done', '', NOW);
  l.changes.push({ ...a, id: 'C9', finding: 'other', status: 'done', doneAt: NOW });
  look(l, at(25)); assert.equal(l.changes[0].result, 'unclear');
  const m = newLedger(); look(m, overloaded());
  const b = propose(m, idea(), NOW); decide(m, b.id, 'accepted', '', NOW); decide(m, b.id, 'done', '', NOW);
  const worse = at(25); worse.tasks = worse.tasks.filter((t) => t.status !== 'done');
  look(m, worse); assert.match(m.changes[0].sideEffect, /finished/);
});
test('the skill notices when it should be better itself', () => {
  const quiet = newLedger(); look(quiet, healthy());
  assert.deepEqual(health(quiet, NOW).notes, []);
  const say = (fill) => { const l = newLedger(); fill(l); return health(l, NOW).notes.join('\n'); };
  const change = (more) => ({ id: 'C', finding: 'loops:T-1', check: 'loops', version: VERSION, at: NOW, status: 'done', ...more });
  assert.match(say((l) => { for (let i = 0; i < 5; i++) l.changes.push(change({ result: i ? 'no effect' : 'worked' })); }), /predictions/);
  assert.match(say((l) => { for (let i = 0; i < 3; i++) l.changes.push(change({ status: 'refused' })); }), /loops.*refused/);
  assert.match(say((l) => miss(l, 'agents hung for a day', NOW)), /missed/);
  assert.match(say((l) => { const s = healthy(); s.unknown = ['run error "new_thing"']; look(l, s); }), /new_thing/);
});
test('a problem older than the last look counts as found late', () => {
  const l = newLedger(); look(l, healthy());
  const s = at(2); CASES[1][2](s); s.tasks.find((t) => t.key === 'T-6').createdAt = ago(40);
  assert.equal(look(l, s).late.length, 1);
});
test('a blind spot that is gone is no longer held against the skill', () => {
  const l = newLedger(); const s = healthy(); s.failed = ['plan']; look(l, s); look(l, at(24));
  assert.deepEqual(health(l, NOW + 24 * HOUR).notes, []);
});
test('each look names work to read by hand, chosen by chance, for what no check covers', () => {
  const picked = new Set();
  for (let i = 0; i < 60; i++) { const { read } = look(newLedger(), healthy()); assert.equal(read.length, 2); picked.add(read[0]); }
  assert.ok(picked.size > 1);
});
test('it looks sooner in trouble and later when all is quiet', () => {
  const l = newLedger(); let r;
  for (let i = 0; i < 4; i++) r = look(l, at(i * 24));
  assert.equal(r.nextLookHours, 48);
  const s = healthy(); CASES[3][2](s);
  assert.ok(look(newLedger(), s).nextLookHours <= 6);
});
