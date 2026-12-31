// What to look for in a company, as plain functions of one snapshot (see collect.mjs). Nothing here reads or changes anything.
const HOUR = 3600_000;
const OPEN = ['todo', 'in_progress', 'in_review', 'blocked'];
const sum = (list, value) => list.reduce((total, item) => total + value(item), 0);
const group = (list, key) => Map.groupBy(list, key);
const hours = (s, then) => (s.now - then) / HOUR;
const holding = ({ plan: p }) => !p || p.fiveHour >= Math.min(0.6, p.windowLimit ?? 0.6) || (p.agents ?? p.week) >= (p.limit ?? 0.85) || p.ahead >= 3 || p.windowAhead >= 0.25;

const recent = (s, then) => then && hours(s, then) <= s.hours;
const runsOf = (s) => s.runs.filter((r) => recent(s, r.createdAt));
// A restart of the container loses the runs of several agents in the same moment. That is no fault of any of them.
const byRestart = (s, run) => run.error === 'process_lost' && s.runs.some((r) => r.error === 'process_lost' && r.agent !== run.agent && Math.abs(r.finishedAt - run.finishedAt) < 120_000);
const failuresOf = (s) => runsOf(s).filter((r) => ['failed', 'timed_out'].includes(r.status) && !byRestart(s, r));
const loadOf = (s, tasks) => tasks.filter((t) => t.agent && ['todo', 'in_progress', 'blocked'].includes(t.status));
// A comment on a task that never started is not work on it.
const lastSign = (t) => (t.lastRunAt ? Math.max(t.lastRunAt, t.lastCommentAt ?? 0) : t.readySince ?? t.createdAt);
const isPaused = (s, name) => s.agents.find((a) => a.name === name)?.status === 'paused';
const isStalled = (s, t) => t.agent && !t.live && !isPaused(s, t.agent) && ['todo', 'in_progress'].includes(t.status)
  && !t.blockers.some((b) => !['done', 'cancelled'].includes(b.status))
  && (['failed', 'timed_out', 'cancelled'].includes(t.lastRunStatus) ? hours(s, t.lastRunAt) >= 1 : hours(s, lastSign(t)) >= (t.lastRunAt ? 24 : 12));
const isLoop = (t) => OPEN.includes(t.status) && (t.reopens >= 3 || t.runs >= 10);
const isMisblocked = (s, t) => t.status === 'blocked' && (t.blockers.length
  ? t.blockers.every((b) => ['done', 'cancelled'].includes(b.status)) || t.blockers.some((b) => OPEN.includes(b.status) && !b.agent)
  : hours(s, t.updatedAt) >= 24);

// Every number a finding or a prediction may use. "@Name" narrows one to an agent. needs: what must have been readable;
// better: which way is good.
export const METRICS = {
  finished: { better: 'up', needs: ['tasks'], of: (s, by) => s.tasks.filter((t) => t.status === 'done' && recent(s, t.completedAt) && by(t.agent)).length },
  failedRuns: { better: 'down', needs: ['runs'], of: (s, by) => failuresOf(s).filter((r) => by(r.agent)).length },
  emptyWakes: { better: 'down', needs: ['runs'], of: (s, by) => runsOf(s).filter((r) => r.status === 'succeeded' && !r.acted && by(r.agent)).length },
  tokens: { better: 'down', needs: ['runs'], of: (s, by) => sum(runsOf(s).filter((r) => by(r.agent)), (r) => r.tokens) },
  openTasks: { better: 'down', needs: ['tasks'], of: (s, by) => loadOf(s, s.tasks).filter((t) => by(t.agent)).length },
  stalled: { better: 'down', needs: ['tasks'], of: (s, by) => s.tasks.filter((t) => isStalled(s, t) && by(t.agent)).length },
  loops: { better: 'down', needs: ['tasks'], of: (s, by) => s.tasks.filter((t) => isLoop(t) && by(t.agent)).length },
  misblocked: { better: 'down', needs: ['tasks'], of: (s, by) => s.tasks.filter((t) => isMisblocked(s, t) && by(t.agent)).length },
  reviewHours: { better: 'down', needs: ['tasks'], of: (s, by) => Math.round(Math.max(0, ...s.tasks.filter((t) => t.status === 'in_review' && t.reviewSince && by(t.reviewer)).map((t) => hours(s, t.reviewSince)))) },
  ownerHours: { better: 'down', needs: ['approvals'], of: (s, by) => Math.round(Math.max(0, ...s.approvals.filter((a) => a.status === 'pending' && by(a.agent)).map((a) => hours(s, a.createdAt)))) },
  waitingRuns: { better: 'down', needs: ['runs'], of: (s, by) => s.runs.filter((r) => r.status === 'running' && hours(s, r.startedAt) >= 1 && r.logBytes < 3000 && by(r.agent)).length },
  longRuns: { better: 'down', needs: ['runs'], of: (s, by) => s.runs.filter((r) => r.status === 'running' && hours(s, r.startedAt) >= 3 && r.logBytes >= 3000 && by(r.agent)).length },
  lateRoutines: { better: 'down', needs: ['routines'], of: (s, by) => s.routines.filter((r) => r.enabled && r.nextRunAt && hours(s, r.nextRunAt) >= 2 && by(r.agent)).length },
  quietGoals: { better: 'down', needs: ['goals'], of: (s) => s.goals.filter((g) => g.status === 'active' && !g.open).length },
  savedHours: { better: 'down', needs: ['plan'], of: (s) => (s.plan ? Math.round(s.plan.saved) : null) },
};
export function measure(s, name) {
  const [metric, agent] = name.split('@');
  const known = METRICS[metric];
  if (!known || known.needs.some((part) => s.failed.includes(part))) return null;
  return known.of(s, (who) => !agent || who === agent);
}

export function check(s) {
  const found = [];
  const say = (name, who, metric, level, since, text) => {
    const value = measure(s, metric);
    if (value !== null) found.push({ id: `${name}:${who}`, check: name, metric, value, level, since, text });
  };
  const list = (tasks) => tasks.slice(0, 5).map((t) => t.key).join(', ') + (tasks.length > 5 ? ` and ${tasks.length - 5} more` : '');
  const each = (items, key, tell) => { for (const [who, part] of group(items, key)) tell(who, part); };
  const oldest = (times) => Math.min(...times);

  each(s.tasks.filter((t) => isStalled(s, t)), (t) => t.agent, (who, tasks) => {
    const why = (t) => (['failed', 'timed_out', 'cancelled'].includes(t.lastRunStatus) ? `its last run ended as ${t.lastError ?? t.lastRunStatus}` : t.lastRunAt ? 'its last run ended without finishing it' : 'it was never started');
    say('stalled', who, `stalled@${who}`, 3, oldest(tasks.map((t) => lastSign(t))), `${who} has ${tasks.length} open task(s) nobody is working on: ${tasks.slice(0, 4).map((t) => `${t.key} (${why(t)})`).join('; ')}`);
  });
  const fresh = runsOf(s);
  each(failuresOf(s), (r) => r.agent, (who, runs) => {
    const all = fresh.filter((r) => r.agent === who).length;
    if (runs.length >= 3 && runs.length / all >= 0.3) say('failing', who, `failedRuns@${who}`, 3, oldest(runs.map((r) => r.createdAt)), `${runs.length} of ${who}'s ${all} runs failed: ${[...new Set(runs.map((r) => r.error ?? r.status))].slice(0, 3).join(', ')}`);
  });
  const waiting = s.runs.filter((r) => r.status === 'running' && hours(s, r.startedAt) >= 1 && r.logBytes < 3000);
  if (waiting.length && !holding(s)) say('waiting-with-room', 'company', 'waitingRuns', 3, oldest(waiting.map((r) => r.startedAt)), `${waiting.length} run(s) have waited over an hour without output although the plan has room`);
  each(s.runs.filter((r) => r.status === 'running' && hours(s, r.startedAt) >= 3 && r.logBytes >= 3000), (r) => r.agent, (who, runs) =>
    say('long-run', who, `longRuns@${who}`, 2, oldest(runs.map((r) => r.startedAt)), `${who} has been in one run for ${Math.round(hours(s, runs[0].startedAt))} hours`));
  each(s.tasks.filter((t) => t.status === 'in_review' && t.reviewSince && hours(s, t.reviewSince) >= 12), (t) => t.reviewer ?? 'nobody named', (who, tasks) =>
    say('review-queue', who, who === 'nobody named' ? 'reviewHours' : `reviewHours@${who}`, 2, oldest(tasks.map((t) => t.reviewSince)), `${tasks.length} task(s) wait for a review by ${who}: ${list(tasks)}`));
  const asks = s.approvals.filter((a) => a.status === 'pending' && hours(s, a.createdAt) >= 12);
  if (asks.length) say('owner-queue', 'owner', 'ownerHours', 2, oldest(asks.map((a) => a.createdAt)), `${asks.length} request(s) wait for the owner: ${asks.slice(0, 3).map((a) => a.title).join('; ')}`);
  each(loadOf(s, s.tasks), (t) => t.agent, (who, tasks) => {
    if (tasks.length < 5) return;
    const boss = s.agents.find((a) => a.name === who)?.manager;
    const free = s.agents.filter((a) => a.manager === boss && a.name !== who && !['paused', 'terminated'].includes(a.status) && loadOf(s, s.tasks).filter((t) => t.agent === a.name).length <= 1);
    say('overload', who, `openTasks@${who}`, 2, tasks.map((t) => t.createdAt).sort((a, b) => a - b)[4], `${who} holds ${tasks.length} open tasks; ${free.length ? `${free.map((a) => a.name).join(', ')} beside them hold at most one` : 'nobody beside them is free'}`);
  });
  each(s.tasks.filter(isLoop), (t) => t.agent ?? 'nobody', (who, tasks) =>
    say('loops', who, `loops@${who}`, 2, null, `${tasks.map((t) => `${t.key} (${t.runs} runs, sent back ${t.reopens} times)`).slice(0, 4).join(', ')} with ${who} goes around in circles`));
  each(fresh.filter((r) => r.status === 'succeeded'), (r) => r.agent, (who, runs) => {
    const empty = runs.filter((r) => !r.acted);
    if (empty.length >= 5 && empty.length / runs.length >= 0.5) say('empty-wakes', who, `emptyWakes@${who}`, 1, null, `${empty.length} of ${who}'s ${runs.length} finished runs changed nothing`);
  });
  each(s.tasks.filter((t) => isMisblocked(s, t)), (t) => t.agent ?? 'nobody', (who, tasks) =>
    say('blockers', who, who === 'nobody' ? 'misblocked' : `misblocked@${who}`, 2, null, `Blocked for no good reason (the blocker is finished, has no owner or is not named): ${list(tasks)}`));
  each(s.routines.filter((r) => r.enabled && r.nextRunAt && hours(s, r.nextRunAt) >= 2), (r) => r.agent, (who, late) =>
    say('late-routine', who, `lateRoutines@${who}`, 3, oldest(late.map((r) => r.nextRunAt)), `Scheduled wake(s) did not come: ${late.map((r) => r.title).join('; ')}`));
  for (const goal of s.goals.filter((g) => g.status === 'active' && !g.open)) say('quiet-goal', goal.title, 'quietGoals', 1, null, `The active goal "${goal.title}" has no open task`);
  if (s.plan?.saved >= 14) say('unused-plan', 'company', 'savedHours', 2, null, `The company is ${Math.round(s.plan.saved)} hours behind the week's pace, so part of the plan will go unused`);
  const all = sum(fresh, (r) => r.tokens);
  each(fresh, (r) => r.agent, (who, runs) => {
    const share = sum(runs, (r) => r.tokens) / all;
    if (share >= 0.4 && new Set(fresh.map((r) => r.agent)).size >= 4 && !measure(s, `finished@${who}`) && !s.tasks.some((t) => t.agent === who && t.status === 'in_review'))
      say('costly', who, `tokens@${who}`, 1, null, `${who} used ${Math.round(share * 100)}% of the tokens and finished nothing in this time`);
  });
  return found.sort((a, b) => b.level - a.level);
}
export const CHECKS = ['stalled', 'failing', 'waiting-with-room', 'long-run', 'review-queue', 'owner-queue', 'overload', 'loops', 'empty-wakes', 'blockers', 'late-routine', 'quiet-goal', 'unused-plan', 'costly'];
