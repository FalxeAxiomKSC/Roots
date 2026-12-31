// Made-up companies with known faults. The self-test proves with them that every check still finds what it should,
// and stays quiet when nothing is wrong. A new or changed check needs a case that fails first.
const HOUR = 3600_000;
export const NOW = Date.parse('2030-05-01T12:00:00Z');
export const ago = (hours) => NOW - hours * HOUR;

export function healthy() {
  const agent = (name, manager, status = 'idle') => ({ name, manager, status, lastRunAt: ago(2) });
  const task = (key, agentName, status, more = {}) => ({
    key, title: `Task ${key}`, status, agent: agentName, goal: 'Goal A', createdAt: ago(40), updatedAt: ago(1), startedAt: ago(20),
    completedAt: status === 'done' ? ago(3) : null, lastRunAt: ago(1), lastRunStatus: 'succeeded', lastError: null, lastCommentAt: ago(1),
    runs: 2, reopens: 0, reviewSince: null, reviewer: null, live: false, blockers: [], ...more,
  });
  const run = (id, agentName, more = {}) => ({
    id, agent: agentName, task: null, status: 'succeeded', error: null, createdAt: ago(5), startedAt: ago(5), finishedAt: ago(4.8),
    tokens: 1000, acted: true, retried: false, logBytes: 50_000, ...more,
  });
  return {
    now: NOW, hours: 24, failed: [], unknown: [],
    agents: [agent('Lead', null), agent('Maker One', 'Lead'), agent('Maker Two', 'Lead'), agent('Checker', 'Lead')],
    tasks: [
      task('T-1', 'Maker One', 'done'), task('T-2', 'Maker Two', 'done'), task('T-3', 'Lead', 'done'), task('T-4', 'Checker', 'done'),
      task('T-5', 'Maker One', 'in_progress', { live: true }), task('T-6', 'Maker Two', 'todo', { createdAt: ago(3), lastRunAt: null, runs: 0 }),
      task('T-7', 'Checker', 'in_review', { reviewSince: ago(2), reviewer: 'Lead' }),
    ],
    runs: ['Lead', 'Maker One', 'Maker Two', 'Checker'].flatMap((name, i) => [run(`r${i}a`, name), run(`r${i}b`, name)]),
    approvals: [], routines: [{ title: 'Morning round', agent: 'Lead', enabled: true, nextRunAt: NOW + 5 * HOUR }],
    goals: [{ title: 'Goal A', status: 'active', open: 3 }],
    plan: { fiveHour: 0.2, week: 0.4, at: ago(0.05), ahead: 1, windowAhead: 0, saved: 0, daysLeft: 3 },
  };
}

const of = (s, key) => s.tasks.find((t) => t.key === key);
const runs = (s, name, count, more) => {
  const made = Array.from({ length: count }, (_, i) => ({ ...s.runs[0], id: `x${name}${i}`, agent: name, ...more }));
  s.runs.push(...made);
  return made;
};
// [the check that must speak, what is wrong, how to make it so, and the same thing just short of a problem]
export const CASES = [
  ['stalled', 'a run was lost, its retry too, and nobody woke the agent again',
    (s) => Object.assign(of(s, 'T-5'), { live: false, lastRunStatus: 'failed', lastError: 'process_lost', lastRunAt: ago(3), lastCommentAt: ago(9) }),
    (s) => Object.assign(of(s, 'T-5'), { live: false, lastRunStatus: 'failed', lastError: 'process_lost', lastRunAt: ago(0.5) })],
  ['stalled', 'a task was handed out and never started',
    (s) => Object.assign(of(s, 'T-6'), { createdAt: ago(20) }), (s) => Object.assign(of(s, 'T-6'), { createdAt: ago(11) })],
  ['failing', 'one agent fails again and again',
    (s) => runs(s, 'Maker One', 3, { status: 'failed', error: 'adapter_failed' }), (s) => runs(s, 'Maker One', 2, { status: 'failed', error: 'adapter_failed' })],
  ['failing', 'one agent loses its runs again and again while the others go on',
    (s) => runs(s, 'Maker One', 3, { status: 'failed', error: 'process_lost' }).forEach((r, i) => { r.finishedAt = ago(3 - i); }),
    (s) => { // the same number of runs, lost with another agent's in the same moments: the container was restarted
      for (const who of ['Maker One', 'Maker Two']) runs(s, who, 3, { status: 'failed', error: 'process_lost' }).forEach((r, i) => { r.finishedAt = ago(3 - i) + (who === 'Maker Two' ? 20_000 : 0); });
    }],
  ['waiting-with-room', 'an agent waits although the 5-hour stop the owner set is not reached',
    (s) => { runs(s, 'Maker One', 1, { status: 'running', startedAt: ago(2), finishedAt: null, logBytes: 300 }); Object.assign(s.plan, { fiveHour: 0.45, windowLimit: 0.5 }); },
    (s) => { runs(s, 'Maker One', 1, { status: 'running', startedAt: ago(2), finishedAt: null, logBytes: 300 }); Object.assign(s.plan, { fiveHour: 0.55, windowLimit: 0.5 }); }],
  ['waiting-with-room', 'an agent waits at the gate although the plan has room',
    (s) => runs(s, 'Maker One', 1, { status: 'running', startedAt: ago(2), finishedAt: null, logBytes: 300 }),
    (s) => { runs(s, 'Maker One', 1, { status: 'running', startedAt: ago(2), finishedAt: null, logBytes: 300 }); s.plan.fiveHour = 0.8; }],
  ['waiting-with-room', 'an agent waits although the 5-hour window is on its pace',
    (s) => { runs(s, 'Maker One', 1, { status: 'running', startedAt: ago(2), finishedAt: null, logBytes: 300 }); s.plan.windowAhead = 0.1; },
    (s) => { runs(s, 'Maker One', 1, { status: 'running', startedAt: ago(2), finishedAt: null, logBytes: 300 }); s.plan.windowAhead = 0.4; }],
  ['long-run', 'a run goes on for hours',
    (s) => runs(s, 'Maker One', 1, { status: 'running', startedAt: ago(4), finishedAt: null }), (s) => runs(s, 'Maker One', 1, { status: 'running', startedAt: ago(2), finishedAt: null })],
  ['review-queue', 'work waits long for a review',
    (s) => { of(s, 'T-7').reviewSince = ago(15); }, (s) => { of(s, 'T-7').reviewSince = ago(10); }],
  ['owner-queue', 'the owner has an old open request',
    (s) => s.approvals.push({ title: 'Hire', agent: 'Lead', status: 'pending', createdAt: ago(20) }), (s) => s.approvals.push({ title: 'Hire', agent: 'Lead', status: 'pending', createdAt: ago(5) })],
  ['overload', 'one agent holds far more than the others',
    (s) => { for (let i = 0; i < 4; i++) s.tasks.push({ ...of(s, 'T-6'), key: `T-1${i}`, agent: 'Maker One' }); },
    (s) => { for (let i = 0; i < 3; i++) s.tasks.push({ ...of(s, 'T-6'), key: `T-1${i}`, agent: 'Maker One' }); }],
  ['loops', 'a task goes back and forth',
    (s) => { of(s, 'T-5').reopens = 3; }, (s) => { of(s, 'T-5').reopens = 2; }],
  ['empty-wakes', 'an agent wakes often and does nothing',
    (s) => runs(s, 'Checker', 5, { acted: false }), (s) => runs(s, 'Checker', 2, { acted: false })],
  ['blockers', 'a task waits for work that is finished',
    (s) => Object.assign(of(s, 'T-6'), { status: 'blocked', blockers: [{ key: 'T-1', status: 'done', agent: 'Maker One' }] }),
    (s) => Object.assign(of(s, 'T-6'), { status: 'blocked', blockers: [{ key: 'T-5', status: 'in_progress', agent: 'Maker One' }] })],
  ['late-routine', 'a scheduled wake did not come',
    (s) => { s.routines[0].nextRunAt = ago(3); }, (s) => { s.routines[0].nextRunAt = ago(1); }],
  ['quiet-goal', 'an active goal has no open work',
    (s) => { s.goals.push({ title: 'Goal B', status: 'active', open: 0 }); }, (s) => { s.goals.push({ title: 'Goal B', status: 'planned', open: 0 }); }],
  ['unused-plan', 'the week will end with plan left over',
    (s) => { s.plan.saved = 15; }, (s) => { s.plan.saved = 9; }],
  ['costly', 'an agent uses much and finishes nothing',
    (s) => { runs(s, 'Maker Two', 1, { tokens: 9000 }); of(s, 'T-2').status = 'cancelled'; of(s, 'T-2').completedAt = null; }, (s) => runs(s, 'Maker Two', 1, { tokens: 9000 })],
];
