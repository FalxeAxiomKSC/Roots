import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aheadHours, nextPace, nextWindowPace, WINDOW_HOLD, WINDOW_SLOWER } from './pace.mjs';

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
  const reset = 168; let state = null; let inWindow = null; let five = 0; let idle = 0; let longest = 0; let stopped = used; let early;
  for (let hour = from; hour < reset - 1e-9; hour += 1 / 12) {
    if (Math.floor(hour / 5 + 1e-9) !== Math.floor((hour - 1 / 12) / 5 + 1e-9)) five = 0;
    const now = hour * HOUR; const reading = { week: Math.floor(used * 100 + 1e-9) / 100, weekResetsAt: reset * HOUR };
    state = nextPace(state, reading, now);
    const ahead = aheadHours(state, now);
    inWindow = nextWindowPace(inWindow, { fiveHour: Math.floor(five * 100 + 1e-9) / 100, resetsAt: (Math.floor(hour / 5 + 1e-9) + 1) * 5 * HOUR }, now);
    const early5 = aheadHours(inWindow, now);
    const agents = five >= 0.75 || reading.week >= 0.85 || ahead >= 5 || early5 >= WINDOW_HOLD || !busy(hour) ? 0 : five >= 0.6 || ahead >= 3 || early5 >= WINDOW_SLOWER ? 1 : 3;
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

test('in the 5-hour window a point costs the time to its reset, over the points left to 75%', () => {
  const start = nextWindowPace(null, { fiveHour: 0, resetsAt: 5 * HOUR }, 0);
  assert.equal(aheadHours(start, 0), 0);
  const then = nextWindowPace(start, { fiveHour: 0.1, resetsAt: 5 * HOUR }, 0); // about 4 minutes a point
  near(aheadHours(then, 0), 0.73);
  assert.equal(aheadHours(then, HOUR), 0);
});
test('use from before the first reading of a window counts, a new window starts afresh, and no window means no pacing', () => {
  const late = nextWindowPace(null, { fiveHour: 0.7, resetsAt: 5 * HOUR }, 2 * HOUR);
  assert.ok(aheadHours(late, 2 * HOUR) >= WINDOW_HOLD);
  assert.equal(aheadHours(nextWindowPace(late, { fiveHour: 0, resetsAt: 10 * HOUR }, 5 * HOUR), 5 * HOUR), 0);
  for (const resetsAt of [undefined, null, 1]) assert.equal(aheadHours(nextWindowPace(late, { fiveHour: 0.5, resetsAt }, 2 * HOUR), 2 * HOUR), 0);
});

// One 5-hour window in steps of a minute, read every 5 minutes. A run cannot be slowed once it has started.
// `speed` is how much of the window one agent uses in an hour, `length` how many minutes a run takes.
function fiveHours({ speed = 1 / 6, length = 15, owner = () => 0, from = 0 } = {}) {
  let used = 0; let state = null; let reading; let runs = []; let idle = 0; let longest = 0; let full = null;
  for (let minute = from; minute < 300; minute += 1) {
    const now = minute * 60;
    if (minute % 5 === 0 || !reading) { reading = Math.floor(used * 100 + 1e-9) / 100; state = nextWindowPace(state, { fiveHour: reading, resetsAt: 5 * HOUR }, now); }
    const ahead = aheadHours(state, now);
    runs = runs.filter((end) => end > minute);
    const most = reading >= 0.75 || ahead >= WINDOW_HOLD ? 0 : reading >= 0.6 || ahead >= WINDOW_SLOWER ? 1 : 3;
    while (runs.length < most) runs.push(minute + length);
    used += runs.length * speed / 60 + owner(minute) / 60;
    if (reading >= 0.75) full ??= 300 - minute;
    idle = runs.length || reading >= 0.75 ? 0 : idle + 1; longest = Math.max(longest, idle);
  }
  return { used, longest, early: full ?? 0 };
}
for (const [name, options] of [
  ['ordinary runs', {}],
  ['heavy agents', { speed: 1 / 3 }],
  ['long runs', { length: 40 }],
  ['short runs', { length: 5 }],
  ['work arrives two hours late', { from: 120 }],
  ['the owner uses a fifth of it in half an hour', { owner: (minute) => (minute > 60 && minute <= 90 ? 0.4 : 0), most: 60 }], // the owner's half hour comes first
]) {
  test(`simulated 5-hour window: ${name}: used up just before its reset, never far too early, without long waits`, () => {
    const { used, longest, early } = fiveHours(options);
    assert.ok(used >= 0.66 && used <= 0.9, `ended at ${used}`);
    assert.ok(early <= 40, `was full ${early} minutes before the reset`);
    assert.ok(longest <= (options.most ?? 45), `waited ${longest} minutes`);
  });
}
test('when a limit is emptied early the pace starts over, so later use is not free; a wobble of a point changes nothing', () => {
  const start = nextPace(null, { week: 0.6, weekResetsAt: 58 * HOUR }, 0);
  const emptied = nextPace(start, { week: 0.1, weekResetsAt: 58 * HOUR }, HOUR);
  assert.ok(aheadHours(nextPace(emptied, { week: 0.2, weekResetsAt: 58 * HOUR }, HOUR), HOUR) > 5);
  const wobble = nextPace(nextPace(start, { week: 0.59, weekResetsAt: 58 * HOUR }, 0), { week: 0.6, weekResetsAt: 58 * HOUR }, 0);
  assert.equal(aheadHours(wobble, 0), 0);
  const before = nextWindowPace(null, { fiveHour: 0.5, resetsAt: 5 * HOUR }, 3 * HOUR);
  const after = nextWindowPace(before, { fiveHour: 0, resetsAt: 5 * HOUR }, 3 * HOUR);
  assert.ok(aheadHours(nextWindowPace(after, { fiveHour: 0.5, resetsAt: 5 * HOUR }, 3 * HOUR), 3 * HOUR) > WINDOW_HOLD);
});

test('the owner\'s use does not hold the agents, until it lowers what is left for them', () => {
  const at = { weekResetsAt: 58 * HOUR };
  const start = nextPace(null, { ...at, week: 0.6, agents: 0.5, limit: 0.85 }, 0);
  const owner = nextPace(start, { ...at, week: 0.66, agents: 0.5, limit: 0.85 }, 0);
  assert.equal(aheadHours(owner, 0), 0);
  const agents = nextPace(owner, { ...at, week: 0.67, agents: 0.51, limit: 0.85 }, 0);
  near(aheadHours(agents, 0), 57 / 34);
  const less = nextPace(owner, { ...at, week: 0.67, agents: 0.51, limit: 0.7 }, 0);
  near(aheadHours(less, 0), 57 / 19);
});
test('a pace from before the owner was told apart is not carried over: what is left is spread over the hours left', () => {
  const old = { week: 0.71, resetsAt: 40 * HOUR, earnedAt: 9.6 * HOUR };
  assert.equal(aheadHours(nextPace(old, { week: 0.71, agents: 0.62, limit: 0.85, weekResetsAt: 40 * HOUR }, 0), 0), 0);
});
test('when the agents\' part turns out smaller than thought, later use is still charged', () => {
  const at = { weekResetsAt: 58 * HOUR, limit: 0.85 };
  const start = nextPace(null, { ...at, week: 0.7, agents: 0.7 }, 0);
  const corrected = nextPace(start, { ...at, week: 0.7, agents: 0.6 }, 0);
  near(aheadHours(nextPace(corrected, { ...at, week: 0.72, agents: 0.62 }, 0), 0), 2 * 57 / 23);
});
