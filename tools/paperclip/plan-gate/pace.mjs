// Spreads what is left of the plan over the hours that are left, for the week and for the 5-hour window alike. Every point
// used, by the agents or by the owner, has to be earned back at the rate of that moment. Hours without use are saved up and
// make later points cheaper. Times are in seconds.
const HOUR = 3600;
export const WEEK_LIMIT = 0.85;
export const WINDOW_LIMIT = 0.75; // work under way can then end below 90%
export const WINDOW_SLOWER = 0.25; // hours ahead of the window's pace: one at a time
export const WINDOW_HOLD = 0.5;
const WEEK = {
  limit: WEEK_LIMIT,
  spare: 1, // reach the limit just before the reset, with room for a late reading or a slow start
  mostSaved: 15, // hours; what a quiet night leaves can be used at full speed the next day
  mostAhead: 10, // hours; a burst by the owner must not stop the agents for days
};
const WINDOW = { limit: WINDOW_LIMIT, spare: 0.25, mostSaved: 1, mostAhead: 1 };

// The same week or window as before, unless it was emptied early. A reading may wobble by a point.
const same = (before, used, resetsAt) => before && Math.abs(before.resetsAt - resetsAt) < HOUR && used > before.used - 0.03;

function next(before, { used, resetsAt }, now, { limit, spare, mostSaved, mostAhead }) {
  const hours = (resetsAt - now) / HOUR - spare;
  if (!Number.isFinite(resetsAt) || !(hours > 0)) return null;
  if (!same(before, used, resetsAt)) return { used, resetsAt, earnedAt: now };
  const cost = Math.max(0, used - before.used) * hours / Math.max(limit - used, 0.001);
  const earnedAt = Math.min(Math.max(before.earnedAt, now - mostSaved * HOUR) + cost * HOUR, now + mostAhead * HOUR);
  return { used: Math.max(used, before.used), resetsAt, earnedAt };
}

export function nextPace(before, { week, weekResetsAt }, now) {
  const pace = next(before && { ...before, used: before.week }, { used: week, resetsAt: weekResetsAt }, now, WEEK);
  return pace && { week: pace.used, resetsAt: pace.resetsAt, earnedAt: pace.earnedAt };
}

// A window is known to have begun empty five hours before its reset, so use from before the first reading counts too.
export function nextWindowPace(before, { fiveHour, resetsAt }, now) {
  return next(same(before, fiveHour, resetsAt) ? before : { used: 0, resetsAt, earnedAt: resetsAt - 5 * HOUR }, { used: fiveHour, resetsAt }, now, WINDOW);
}

export const aheadHours = (pace, now) => (pace ? Math.max(0, pace.earnedAt - now) / HOUR : 0);
