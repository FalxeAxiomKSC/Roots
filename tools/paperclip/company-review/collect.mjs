// Reads one snapshot of the company from Paperclip's database, in a transaction that cannot write.
// It takes titles, times, states and counts; never settings, prompts, keys or what agents wrote.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const HOUR = 3600_000;
const KNOWN_ERRORS = ['adapter_failed', 'process_lost', 'timeout', 'cancelled', 'agent_not_found', 'claude_auth_required'];
const KNOWN_STATES = ['backlog', 'todo', 'in_progress', 'in_review', 'done', 'blocked', 'cancelled'];

export const redact = (text) => String(text)
  .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[key]').replace(/\bsk-[\w-]{8,}/g, '[key]').replace(/\b[0-9a-f]{32,}\b/gi, '[key]')
  .replace(/((?:password|secret|token|api_?key|authorization)["']?\s*[:=]\s*)("[^"]*"|\S+)/gi, '$1[hidden]');

const QUERIES = {
  agents: `select a.name, a.status, m.name as manager, a.last_heartbeat_at as "lastRunAt" from agents a left join agents m on m.id = a.reports_to where a.status <> 'terminated'`,
  tasks: `select coalesce(i.identifier, left(i.id::text, 8)) as key, i.title, i.status, a.name as agent, g.title as goal, i.created_at as "createdAt", i.updated_at as "updatedAt",
      i.started_at as "startedAt", i.completed_at as "completedAt", r.last_at as "lastRunAt", l.status as "lastRunStatus", l.error_code as "lastError",
      (select max(created_at) from issue_comments c where c.issue_id = i.id) as "lastCommentAt", coalesce(r.n, 0)::int as runs, coalesce(r.live, false) as live,
      (select count(*)::int from activity_log x where x.entity_id = i.id::text and x.action = 'issue.updated' and x.details->>'status' in ('todo', 'in_progress') and x.details->'_previous'->>'status' in ('in_review', 'done')) as reopens,
      (select max(created_at) from activity_log x where x.entity_id = i.id::text and x.action = 'issue.updated' and (x.details->>'status' = 'todo' or x.details->>'assigneeAgentId' is not null)) as "readySince",
      case when i.status = 'in_review' then coalesce((select max(created_at) from activity_log x where x.entity_id = i.id::text and x.action = 'issue.updated' and x.details->>'status' = 'in_review'), i.updated_at) end as "reviewSince",
      (select name from agents p where p.id::text = i.execution_state->'currentParticipant'->>'agentId') as reviewer,
      coalesce((select json_agg(json_build_object('key', b.identifier, 'status', b.status, 'agent', coalesce(b.assignee_agent_id::text, b.assignee_user_id))) from issue_relations q join issues b on b.id = q.issue_id where q.related_issue_id = i.id and q.type = 'blocks'), '[]') as blockers
    from issues i left join agents a on a.id = i.assignee_agent_id left join goals g on g.id = i.goal_id
    left join lateral (select count(*) as n, max(created_at) as last_at, bool_or(status in ('queued', 'running')) as live from heartbeat_runs h where h.company_id = i.company_id and h.context_snapshot->>'issueId' = i.id::text) r on true
    left join lateral (select status, error_code from heartbeat_runs h where h.company_id = i.company_id and h.context_snapshot->>'issueId' = i.id::text order by created_at desc limit 1) l on true
    where i.hidden_at is null and (i.status not in ('done', 'cancelled') or i.updated_at > now() - interval '14 days')`,
  runs: `select left(h.id::text, 8) as id, a.name as agent, h.context_snapshot->>'issueId' as task, h.status, h.error_code as error, h.created_at as "createdAt", h.started_at as "startedAt", h.finished_at as "finishedAt",
      coalesce(h.log_bytes, 0)::int as "logBytes", coalesce((h.usage_json->>'inputTokens')::numeric, 0)::float8 + coalesce((h.usage_json->>'outputTokens')::numeric, 0)::float8 as tokens,
      exists (select 1 from issue_comments c where c.created_by_run_id = h.id) or exists (select 1 from activity_log x where x.run_id = h.id and x.action not like 'heartbeat.%' and x.action not in ('issue.checked_out', 'issue.read_marked', 'issue.checkout_lock_adopted', 'issue.released')) as acted,
      exists (select 1 from heartbeat_runs n where n.retry_of_run_id = h.id) as retried
    from heartbeat_runs h join agents a on a.id = h.agent_id where h.created_at > now() - interval '14 days' or h.status in ('queued', 'running')`,
  approvals: `select coalesce(p.payload->>'title', p.payload->>'name', p.type) as title, a.name as agent, p.status, p.created_at as "createdAt" from approvals p left join agents a on a.id = p.requested_by_agent_id where p.status = 'pending'`,
  routines: `select r.title, a.name as agent, (t.enabled and r.status = 'active' and a.status <> 'paused') as enabled, t.next_run_at as "nextRunAt" from routine_triggers t join routines r on r.id = t.routine_id left join agents a on a.id = r.assignee_agent_id where t.kind = 'schedule'`,
  goals: `select g.title, g.status, (select count(*)::int from issues i where i.goal_id = g.id and i.status in ('backlog', 'todo', 'in_progress', 'in_review', 'blocked')) as open from goals g`,
};

function readPlan(home, now) {
  const json = (name) => { try { return JSON.parse(readFileSync(`${home}/.roots-plan-gate/${name}`, 'utf8')); } catch { return null; } };
  const plan = json('plan.json');
  if (!plan || plan.failed) return null;
  const aheadOf = (name) => { const earned = json(name)?.earnedAt; return earned ? (earned * 1000 - now) / HOUR : 0; };
  const ahead = aheadOf('pace.json');
  return { fiveHour: plan.fiveHour, week: plan.week, agents: plan.agents, limit: plan.limit, windowLimit: plan.windowLimit, at: plan.at, ahead: Math.max(0, ahead), windowAhead: Math.max(0, aheadOf('window-pace.json')), saved: Math.max(0, -ahead), daysLeft: (plan.weekResetsAt * 1000 - now) / HOUR / 24 };
}

export function connect() {
  const postgres = createRequire('/app/packages/db/package.json')('postgres');
  return postgres(process.env.ROOTS_DATABASE || 'postgres://paperclip:paperclip@127.0.0.1:54329/paperclip', { max: 1, connection: { default_transaction_read_only: 'on', statement_timeout: 20_000 }, onnotice() {} });
}

export async function collect(sql, { hours = 24, home = '/paperclip' } = {}) {
  const s = { now: Date.now(), hours, failed: [], unknown: [] };
  for (const [part, query] of Object.entries(QUERIES)) {
    try {
      s[part] = (await sql.unsafe(query)).map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Date ? value.getTime() : value])));
    } catch (error) {
      s[part] = [];
      s.failed.push(part);
      s.why = [...(s.why ?? []), `${part}: ${redact(error.message)}`];
    }
  }
  s.plan = readPlan(home, s.now);
  if (!s.plan) s.failed.push('plan');
  const odd = (list, known, what) => [...new Set(list)].filter((x) => x && !known.includes(x)).map((x) => `${what} "${redact(x)}"`);
  s.unknown = [...odd(s.runs.filter((r) => s.now - r.createdAt < hours * HOUR).map((r) => r.error), KNOWN_ERRORS, 'run error'), ...odd(s.tasks.map((t) => t.status), KNOWN_STATES, 'task state')];
  return s;
}
