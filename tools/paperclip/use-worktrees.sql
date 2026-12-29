-- Gives every task its own git worktree and branch, for projects that use the Roots checkout.
-- Same settings as Paperclip's own page: experimental "isolated workspaces", then the project's policy.
\set ON_ERROR_STOP on
\if :{?checkout}
\else
  \set checkout /paperclip/workspace/Roots
\endif
begin;
insert into instance_settings (singleton_key) values ('default') on conflict (singleton_key) do nothing;
update instance_settings set experimental = experimental || '{"enableIsolatedWorkspaces": true}', updated_at = now();
update projects p set updated_at = now(), execution_workspace_policy = '{
    "enabled": true, "defaultMode": "isolated_workspace", "allowIssueOverride": false,
    "workspaceStrategy": {"type": "git_worktree", "baseRef": "main", "branchTemplate": "agents/{{issue.identifier}}-{{slug}}"}}'
  where company_id = (select id from companies where issue_prefix = 'ROO')
    and exists (select 1 from project_workspaces w where w.project_id = p.id and w.cwd = :'checkout');
commit;
select name, execution_workspace_policy ->> 'defaultMode' as mode from projects order by name;
