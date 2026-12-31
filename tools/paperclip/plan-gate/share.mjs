// Divides the plan's week between the agents and the owner. The plan only says what everyone used together, and Paperclip
// knows what each run cost, but not how many points of the week that was. The agents can never have used more than everyone
// together, so the stretch in which the week grew least for what they spent shows what their work costs in points.
// Until such a stretch is known, all use counts as the agents' own. Times are in seconds.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

export const AGENTS_LIMIT = 0.85; // of the week; the other 15 points are the owner's, and for runs that end a little late
export const TOTAL_LIMIT = 0.95; // for everyone together
const HOUR = 3600;
const LEAST = 0.04; // a shorter stretch says too little
// Readings are whole points. Right after another reading a new point was only just reached; after a gap nearly one more may
// have been used than the reading shows.
const hidden = (before, reading) => (before && reading.at - before.at < 1200 ? 0.003 : 0.01);

const spent = (runs, from, to) => runs.reduce((sum, { start, end, cost }) => {
  const shared = Math.min(end, to) - Math.max(start, from);
  return shared > 0 ? sum + cost * shared / (end - start) : sum;
}, 0);

// Weeks as lists of readings. A week also ends when it is emptied early.
function weeks(readings) {
  const list = [];
  for (const reading of readings) {
    const last = list.at(-1)?.at(-1);
    if (last && Math.abs(last.weekResetsAt - reading.weekResetsAt) < HOUR && reading.week > last.week - 0.03) list.at(-1).push(reading);
    else list.push([reading]);
  }
  return list;
}

function pointsPerCost(all, runs) {
  let least = null;
  for (const week of all) {
    // The first reading of each point is enough.
    const steps = week.map((r, i) => ({ ...r, hidden: hidden(week[i - 1], r) })).filter((r, i) => !i || r.week > week[i - 1].week);
    const total = steps.map((r) => spent(runs, steps[0].at, r.at));
    for (let i = 0; i < steps.length; i++) for (let j = i + 1; j < steps.length; j++) {
      const points = steps[j].week - steps[i].week; const cost = total[j] - total[i];
      if (points > LEAST - 1e-9 && cost > 0) least = Math.min(least ?? Infinity, (points + steps[j].hidden) / cost);
    }
  }
  return least;
}

export function splitUse(readings, runs) {
  const all = weeks(readings); const week = all.at(-1); const [first] = week; const now = week.at(-1);
  const perCost = runs?.length ? pointsPerCost(all, runs) : null;
  if (perCost === null) return { agents: now.week, owner: 0, limit: AGENTS_LIMIT, perCost };
  const since = Math.max(0, now.week - first.week);
  const agents = first.week + Math.min(since, perCost * spent(runs, first.at, now.at));
  const owner = now.week - agents;
  return { agents, owner, limit: Math.min(AGENTS_LIMIT, TOTAL_LIMIT - owner), perCost };
}

// rows: finished runs, oldest first. Claude reports the running total of a session, so what came before is taken off.
// working: when the agents at work now began. A run without a known cost is given the average cost of its time.
export function runCosts(rows, working, now) {
  const before = new Map();
  const runs = rows.filter((r) => r.seconds > 0).map(({ session, end, seconds, cost }) => {
    if (cost === null) return { start: end - seconds, end, cost };
    const earlier = before.get(session) ?? 0;
    if (session) before.set(session, cost);
    return { start: end - seconds, end, cost: cost >= earlier ? cost - earlier : cost };
  });
  const known = runs.filter((r) => r.cost !== null);
  const time = known.reduce((sum, r) => sum + r.end - r.start, 0);
  const average = time ? known.reduce((sum, r) => sum + r.cost, 0) / time : 0;
  return [...runs.map((r) => (r.cost === null ? { ...r, cost: average * (r.end - r.start) } : r)),
    ...working.filter((start) => start < now).map((start) => ({ start, end: now, cost: average * (now - start) }))];
}

// A run that was lost has no working time on record. One with a very short log only waited at the gate; the others are
// taken to have worked for half an hour at most.
const QUERY = `select usage_json->>'persistedSessionId' as session, extract(epoch from finished_at)::float8 as "end", (usage_json->>'costUsd')::float8 as cost,
    coalesce((result_json->>'duration_ms')::float8 / 1000, case when coalesce(log_bytes, 0) < 3000 then 0 else least(1800, extract(epoch from finished_at - started_at)) end)::float8 as seconds
  from heartbeat_runs where finished_at > now() - interval '14 days' and started_at is not null order by finished_at`;

export async function readRuns() {
  if (process.env.ROOTS_RUNS) return JSON.parse(readFileSync(process.env.ROOTS_RUNS, 'utf8'));
  const postgres = createRequire('/app/packages/db/package.json')('postgres');
  const sql = postgres('postgres://paperclip:paperclip@127.0.0.1:54329/paperclip', { max: 1, connect_timeout: 5, connection: { default_transaction_read_only: 'on', statement_timeout: 10_000 }, onnotice() {} });
  try { return [...await sql.unsafe(QUERY)]; } finally { await sql.end({ timeout: 2 }); }
}
