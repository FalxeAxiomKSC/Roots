-- Moves the ROO company's agents to Claude Code and leaves every one of them paused.
-- Run only while the Paperclip server is stopped. See README.md.
\set ON_ERROR_STOP on
begin;

do $$ begin
  if (select count(*) from companies where issue_prefix = 'ROO') <> 1 then
    raise exception 'Expected exactly one company with prefix ROO. Nothing was changed.';
  end if;
  if exists (select 1 from agents a join companies c on c.id = a.company_id
             where c.issue_prefix = 'ROO' and a.status <> 'terminated' and a.adapter_type = 'claude_local') then
    raise exception 'Some agents already use Claude. Nothing was changed.';
  end if;
end $$;

-- The original settings, used by undo-switch.sql.
create schema claude_switch;
create table claude_switch.agents as
  select a.* from agents a join companies c on c.id = a.company_id
  where c.issue_prefix = 'ROO' and a.status <> 'terminated';
create table claude_switch.agent_runtime_state as
  select s.* from agent_runtime_state s join claude_switch.agents a on a.id = s.agent_id;

-- Work that was cut off when the server was killed must not restart by itself.
update heartbeat_runs set status = 'cancelled', finished_at = now(), updated_at = now(),
  error = 'Closed while moving agents to Claude Code'
  where status in ('queued', 'running') and agent_id in (select id from claude_switch.agents);
update agent_wakeup_requests set status = 'cancelled', finished_at = now(), updated_at = now(),
  error = 'Closed while moving agents to Claude Code'
  where status in ('queued', 'claimed', 'deferred_issue_execution')
    and agent_id in (select id from claude_switch.agents);
update issues set checkout_run_id = null, execution_run_id = null, execution_agent_name_key = null,
  execution_locked_at = null
  where company_id = (select id from companies where issue_prefix = 'ROO')
    and (checkout_run_id is not null or execution_run_id is not null or execution_locked_at is not null);

-- An OpenCode session cannot be resumed by Claude Code.
update agent_runtime_state set session_id = null, adapter_type = 'claude_local', last_error = null, updated_at = now()
  where agent_id in (select id from claude_switch.agents);

update agents a set
  adapter_type = 'claude_local',
  adapter_config =
    -- keep where each agent's instructions and skills live; drop the OpenCode-only settings
    (select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from jsonb_each(a.adapter_config)
       where key like 'instructions%' or key in ('cwd', 'paperclipSkillSync', 'workspaceStrategy'))
    || jsonb_build_object(
      'model', case when a.role in ('pm', 'researcher') then 'claude-haiku-5-5' else 'claude-sonnet-5-6' end,
      'maxTurnsPerRun', 60,
      'timeoutSec', 1800,
      -- Paperclip passes its own ANTHROPIC_API_KEY to agents, which would bill the API
      -- instead of using the plan. An empty value here switches that off.
      'env', '{"ANTHROPIC_API_KEY": {"type": "plain", "value": ""}}'::jsonb),
  runtime_config = jsonb_set(a.runtime_config, '{heartbeat}',
    coalesce(a.runtime_config -> 'heartbeat', '{}'::jsonb) || '{"enabled": false, "maxConcurrentRuns": 1}'::jsonb),
  status = 'paused', pause_reason = 'manual', paused_at = now(), updated_at = now()
  where a.id in (select id from claude_switch.agents);

commit;

select name, adapter_type, adapter_config ->> 'model' as model, status,
  runtime_config #>> '{heartbeat,enabled}' as timer
  from agents where id in (select id from claude_switch.agents) order by name;
