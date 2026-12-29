-- Puts the agents back exactly as switch-to-claude.sql found them, but paused.
-- Run only while the Paperclip server is stopped.
\set ON_ERROR_STOP on
begin;
update agents a set adapter_type = o.adapter_type, adapter_config = o.adapter_config,
  runtime_config = o.runtime_config, status = 'paused', pause_reason = 'manual', paused_at = now(), updated_at = now()
  from claude_switch.agents o where o.id = a.id;
update agent_runtime_state s set adapter_type = o.adapter_type, session_id = o.session_id, updated_at = now()
  from claude_switch.agent_runtime_state o where o.agent_id = s.agent_id;
drop schema claude_switch cascade;
commit;
