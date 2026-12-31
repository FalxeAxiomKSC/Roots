import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCosts, splitUse } from './share.mjs';

const HOUR = 3600;
const reset = 168 * HOUR;
const near = (value, wanted, by) => assert.ok(Math.abs(value - wanted) <= by, `${value} is not ${wanted}`);
const reading = (hour, week) => ({ at: hour * HOUR, week, weekResetsAt: reset });
const run = (from, to, cost) => ({ start: from * HOUR, end: to * HOUR, cost });

test('without records of the runs, or before a rate is known, all use counts as the agents\' own, as it did before', () => {
  for (const runs of [null, [], [run(1, 2, 3)]]) {
    assert.deepEqual(splitUse([reading(0, 0.2), reading(2, 0.22)], runs), { agents: 0.22, owner: 0, limit: 0.85, perCost: null });
  }
});
test('use while no agent works is the owner\'s, and use while both work is divided', () => {
  // Alone at night the agents use 5 points for 50. In the morning only the owner is at work, then both.
  const readings = [reading(0, 0.1), reading(5, 0.15), reading(8, 0.19), reading(13, 0.28)];
  const { agents, owner, limit } = splitUse(readings, [run(0, 5, 50), run(8, 13, 50)]);
  near(agents, 0.1 + 0.1, 0.021); near(owner, 0.08, 0.021); assert.equal(limit, 0.85);
});
test('what was used before the first reading counts as spent, not as the owner\'s, so the reserve is still whole', () => {
  const { owner, limit } = splitUse([reading(100, 0.56), reading(105, 0.61)], [run(100, 105, 50)]);
  near(owner, 0, 0.001); assert.equal(limit, 0.85);
});
test('the owner slows the agents only once 10 points of the reserve are gone, and the last 5 stay free', () => {
  const night = [reading(0, 0), reading(5, 0.05)]; const work = [run(0, 5, 50)];
  assert.equal(splitUse([...night, reading(9, 0.13)], work).limit, 0.85);
  const much = splitUse([...night, reading(9, 0.35)], work);
  near(much.limit, 0.95 - much.owner, 1e-9); assert.ok(much.limit < 0.7);
});
test('a new week, or one emptied early, starts afresh but keeps the rate', () => {
  const old = [{ at: -20 * HOUR, week: 0.5, weekResetsAt: 0 }, { at: -15 * HOUR, week: 0.55, weekResetsAt: 0 }];
  const runs = [run(-20, -15, 50), run(1, 2, 10)];
  const fresh = splitUse([...old, reading(0.5, 0.01), reading(3, 0.06)], runs);
  near(fresh.agents, 0.01 + 0.012, 0.002);
  const emptied = splitUse([...old, reading(0.2, 0.4), reading(0.5, 0.01), reading(3, 0.06)], runs);
  near(emptied.agents, 0.01 + 0.012, 0.002);
});
test('a session\'s running total is turned into what each run cost, and unknown costs are estimated, not left out', () => {
  const rows = [
    { session: 'a', end: 1 * HOUR, seconds: HOUR, cost: 2 }, { session: 'a', end: 3 * HOUR, seconds: HOUR, cost: 5 },
    { session: 'b', end: 4 * HOUR, seconds: HOUR, cost: 1 }, { session: null, end: 6 * HOUR, seconds: HOUR, cost: null },
  ];
  const runs = runCosts(rows, [5 * HOUR], 5.5 * HOUR);
  assert.deepEqual(runs.map((r) => r.cost), [2, 3, 1, 2, 1]); // 2 an hour on average; the last has been at work for half an hour
  assert.deepEqual([runs[1].start, runs[1].end], [2 * HOUR, 3 * HOUR]);
});

// A week in which the truth is known: agents in runs of uneven length and cost, an owner by day, readings in whole points.
for (const [name, owner, noise] of [
  ['the owner is away', () => 0, 0.2], ['the owner works by day', (h) => (h % 24 > 9 && h % 24 < 17 ? 0.0004 : 0), 0.2],
  ['the owner works a lot, and runs cost very uneven amounts', (h) => (h % 24 > 8 && h % 24 < 20 ? 0.0007 : 0), 0.5],
]) {
  test(`simulated week: ${name}: the agents' part is known within a few points`, () => {
    let seed = 7; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const runs = []; const readings = []; let total = 0; let mine = 0; let left = 0; let rate = 0; let cost = 0; let under = 0; let over = 0;
    for (let minute = 0; minute < 6 * 24 * 60; minute += 1) {
      const hour = minute / 60;
      if (left <= 0 && random() < 0.05) { left = 5 + Math.floor(random() * 30); rate = 0.0001 * (1 + noise * (2 * random() - 1)); cost = 0.0001 * left * 1000; runs.push(run(hour, hour + left / 60, cost)); }
      if (left > 0) { total += rate; mine += rate; left -= 1; }
      total += owner(hour) / 60 * 10;
      if (minute % 10 === 0) readings.push(reading(hour, Math.floor(total * 100) / 100));
      if (minute % 360 === 0 && hour > 48) {
        const error = splitUse(readings, runs.filter((r) => r.end <= hour * HOUR)).agents - mine;
        under = Math.min(under, error); over = Math.max(over, error);
      }
    }
    assert.ok(total < 1, `${total}`);
    assert.ok(under >= -0.03 && over <= 0.06, `off by ${under} to ${over} of ${mine}, total ${total}`);
  });
}
