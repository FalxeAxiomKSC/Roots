// Spreads what is left of the plan's week over the hours that are left. Every point used, by the agents or by the owner,
// has to be earned back at the rate of that moment. Hours without use are saved up and make later points cheaper.
// Times are in seconds.
export const WEEK_LIMIT = 0.85;
const HOUR = 3600;
const SPARE_HOURS = 1; // reach the limit just before the reset, with room for a late reading or a slow start
const MOST_SAVED = 15; // hours; what a quiet night leaves can be used at full speed the next day
const MOST_AHEAD = 10; // hours; a burst by the owner must not stop the agents for days

export function nextPace(before, { week, weekResetsAt }, now) {
  const hours = (weekResetsAt - now) / HOUR - SPARE_HOURS;
  if (!Number.isFinite(weekResetsAt) || !(hours > 0)) return null;
  const same = before && Math.abs(before.resetsAt - weekResetsAt) < HOUR;
  if (!same) return { week, resetsAt: weekResetsAt, earnedAt: now };
  const used = Math.max(0, week - before.week);
  const cost = used * hours / Math.max(WEEK_LIMIT - week, 0.001);
  const earnedAt = Math.min(Math.max(before.earnedAt, now - MOST_SAVED * HOUR) + cost * HOUR, now + MOST_AHEAD * HOUR);
  return { week: Math.max(week, before.week), resetsAt: weekResetsAt, earnedAt };
}

export const aheadHours = (pace, now) => (pace ? Math.max(0, pace.earnedAt - now) / HOUR : 0);
