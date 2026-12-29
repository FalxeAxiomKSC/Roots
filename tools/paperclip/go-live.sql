-- Unpauses the ROO company's agents and sets calm timers. Run after one agent has finished a test task.
-- Agents without a timer still wake when they are given a task or mentioned.
\set ON_ERROR_STOP on
begin;
with timers(name, seconds) as (values
  ('Canopy Keeper', 14400), ('Cairn Builder', 14400),   -- every 4 hours
  ('Tide Keeper', 86400), ('Daily Planner', 86400))     -- once a day
update agents a set
  runtime_config = jsonb_set(a.runtime_config, '{heartbeat}', a.runtime_config -> 'heartbeat'
    || jsonb_build_object('enabled', t.seconds is not null, 'intervalSec', coalesce(t.seconds, 0))),
  -- count from now, otherwise every timer would fire at once
  last_heartbeat_at = now(),
  status = 'idle', pause_reason = null, paused_at = null, updated_at = now()
  from claude_switch.agents o left join timers t on t.name = o.name
  where o.id = a.id and a.adapter_type = 'claude_local'
    -- UX Designer was paused by hand before the switch, so it stays paused
    and o.pause_reason is distinct from 'manual';
commit;
select name, status, runtime_config #>> '{heartbeat,enabled}' as timer, runtime_config #>> '{heartbeat,intervalSec}' as seconds
  from agents where id in (select id from claude_switch.agents) order by name;
