import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aheadHours, nextPace } from './pace.mjs';

const HOUR = 3600;
const near = (value, wanted, by = 0.05) => assert.ok(Math.abs(value - wanted) <= by, `${value} is not ${wanted}`);

test('a point costs the hours that are left, over the points that are left', () => {
  // 58 hours to go. The aim is to be done 1 hour early: 57 hours for 28 points is 2 hours a point.
  const first = nextPace(null, { week: 0.56, weekResetsAt: 58 * HOUR }, 0);
  assert.equal(aheadHours(first, 0), 0);
  const then = nextPace(first, { week: 0.57, weekResetsAt: 58 * HOUR }, 0);
  near(aheadHours(then, 0), 2.04);
  near(aheadHours(then, HOUR), 1.04);
  assert.equal(aheadHours(then, 9 * HOUR), 0);
});
test('hours in which nothing was used make every later point cheaper', () => {
  const start = nextPace(null, { week: 0.5, weekResetsAt: 105 * HOUR }, 0);
  const soon = nextPace(start, { week: 0.51, weekResetsAt: 105 * HOUR }, 0);
  const late = nextPace(start, { week: 0.51, weekResetsAt: 105 * HOUR }, 60 * HOUR);
  assert.ok(aheadHours(late, 60 * HOUR) < aheadHours(soon, 0) / 2);
});
test('a quiet night is saved up, so the next morning starts at full speed', () => {
  const start = nextPace(null, { week: 0.5, weekResetsAt: 105 * HOUR }, 0);
  const morning = nextPace(start, { week: 0.53, weekResetsAt: 105 * HOUR }, 12 * HOUR); // 3 points cost about 8 hours
  assert.equal(aheadHours(morning, 12 * HOUR), 0);
});
test('a burst of use by the owner holds the agents for a few hours, not for days', () => {
  const start = nextPace(null, { week: 0.3, weekResetsAt: 120 * HOUR }, 0);
  assert.equal(aheadHours(nextPace(start, { week: 0.6, weekResetsAt: 120 * HOUR }, 0), 0), 10);
});
test('the last hour is free, a new week starts afresh, and without a reset time there is no pacing', () => {
  const start = nextPace(null, { week: 0.6, weekResetsAt: 30 * HOUR }, 0);
  const used = nextPace(start, { week: 0.63, weekResetsAt: 30 * HOUR }, 0);
  assert.ok(aheadHours(used, 0) > 2);
  assert.equal(aheadHours(nextPace(used, { week: 0.7, weekResetsAt: 30 * HOUR }, 29.5 * HOUR), 29.5 * HOUR), 0);
  assert.equal(aheadHours(nextPace(used, { week: 0.02, weekResetsAt: 198 * HOUR }, 30.1 * HOUR), 30.1 * HOUR), 0);
  for (const weekResetsAt of [undefined, null, -5]) assert.equal(aheadHours(nextPace(used, { week: 0.7, weekResetsAt }, 0), 0), 0);
});

// A whole plan week in steps of 5 minutes. A full 5-hour window is a tenth of the week, as measured on the real plan, and
// three agents fill one in two hours. Readings are whole points. Returns the use at the end, or when
// the agents stopped for the week, and the longest idle stretch.
function week({ from = 0, used = 0, busy = () => true, owner = () => 0 } = {}) {
  const reset = 168; let state = null; let five = 0; let idle = 0; let longest = 0; let stopped = used; let early;
  for (let hour = from; hour < reset - 1e-9; hour += 1 / 12) {
    if (Math.floor(hour / 5 + 1e-9) !== Math.floor((hour - 1 / 12) / 5 + 1e-9)) five = 0;
    const now = hour * HOUR; const reading = { week: Math.floor(used * 100 + 1e-9) / 100, weekResetsAt: reset * HOUR };
    state = nextPace(state, reading, now);
    const ahead = aheadHours(state, now);
    const agents = five >= 0.75 || reading.week >= 0.85 || ahead >= 5 || !busy(hour) ? 0 : five >= 0.6 || ahead >= 3 ? 1 : 3;
    const spent = Math.min(1 - five, agents * (1 / 12) / 6 + owner(hour) / 12);
    five += spent; used += spent / 10; if (reading.week < 0.85) stopped = used; else early ??= reset - hour;
    idle = agents || !busy(hour) || reading.week >= 0.85 ? 0 : idle + 1 / 12; longest = Math.max(longest, idle);
  }
  return { used: stopped, longest, early: early ?? 0 };
}
const awake = (hour) => hour % 24 < 9;
for (const [name, options] of [
  ['agents always have work', {}],
  // Their last working hour is 15 hours before the reset, which nobody can know beforehand; that costs a few points.
  ['agents have work for 9 hours a day', { busy: awake, least: 0.79 }],
  ['pacing begins with 58 hours left and 56% used', { from: 110, used: 0.56 }],
  ['nothing happens for the first four days', { busy: (hour) => hour > 96 }],
  ['the owner works too', { owner: (hour) => (hour % 24 > 14 && hour % 24 < 18 ? 0.15 : 0), most: 10, early: 10 }], // the owner's hours come first
]) {
  test(`simulated week: ${name}: the limit is reached just in time, the buffer is kept, and no wait is long`, () => {
    const { used, longest, early } = week(options);
    assert.ok(used >= (options.least ?? 0.83) && used <= 0.87, `ended at ${used}`);
    assert.ok(early <= (options.early ?? 1.5), `reached the limit ${early} hours before the reset`);
    assert.ok(longest <= (options.most ?? 4), `waited ${longest} hours`);
  });
}
