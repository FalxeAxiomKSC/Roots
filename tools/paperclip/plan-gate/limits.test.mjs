import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLimits } from './limits.mjs';
import { splitUse } from './share.mjs';

const file = join(mkdtempSync(join(tmpdir(), 'limits-')), 'plan-shares.json');
const reading = (text) => { writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text)); return readLimits(file); };
const roots = (week, fiveHour, total = 95) => ({ total, shares: { roots: { week, fiveHour } } });

test('what the owner set counts', () => {
  assert.deepEqual(reading(roots(60, 50, 90)), { agents: 0.6, total: 0.9, window: 0.5, source: 'owner' });
  assert.deepEqual(reading(roots(0, 5, 50)), { agents: 0, total: 0.5, window: 0.05, source: 'owner' });
});
test('a row for another use changes nothing for Roots', () => {
  const more = roots(60, 50); more.shares.other = { week: 20 }; more.note = 'x';
  assert.equal(reading(more).agents, 0.6);
});
test('without the file the standard counts', () => {
  assert.deepEqual(readLimits(`${file}.none`), { agents: 0.85, total: 0.95, window: 0.75, source: 'standard' });
});
test('a file that makes no sense counts as a whole for nothing', () => {
  const bad = ['', '{"total": 95, "sha', 'null', '[]', {}, { total: 95 }, roots('60', 50), roots(null, 50), roots(96, 50), roots(-5, 50),
    roots(60, 0), roots(60, 100), roots(60, 50, 101), roots(60, 50, 45), roots(90, 50, 80)];
  for (const text of bad) assert.deepEqual(reading(text), { agents: 0.85, total: 0.95, window: 0.75, source: 'damaged' }, JSON.stringify(text));
});
test('the split of the week follows what the owner set, known or not', () => {
  const limits = { agents: 0.6, total: 0.9 };
  const at = (hour, week) => ({ at: hour * 3600, week, weekResetsAt: 100 * 3600 });
  assert.equal(splitUse([at(1, 0.4)], null, limits).limit, 0.6);
  const runs = [{ start: 3600, end: 7200, cost: 10 }];
  assert.equal(splitUse([at(1, 0.1), at(2, 0.2), at(9, 0.3)], runs, limits).limit, 0.6);
  const late = splitUse([at(1, 0.1), at(2, 0.2), at(9, 0.6)], runs, limits);
  assert.ok(Math.abs(late.limit - (0.9 - late.owner)) < 1e-9 && late.limit < 0.6);
});
