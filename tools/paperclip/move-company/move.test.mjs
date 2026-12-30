import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, start, withOwner } from './move.mjs';

const board = () => ({
  agents: [
    { id: 'builder', name: 'Builder', title: 'Engineer', role: 'You build.', reportsTo: 'Lead', schedule: { hours: [3, 15], minute: 34 } },
    { id: 'lead', name: 'Lead', title: 'Head', role: 'You lead.', reportsTo: 'You' },
    { id: 'tide', name: 'Tide', title: 'Ops', role: 'You keep watch.', reportsTo: 'Lead', schedule: { hours: [...Array(24).keys()], minute: 51 } },
  ],
  playbooks: [{ id: 'builder', soul: 'Stone by stone.', heartbeat: 'Look, build, report.' }, { id: 'lead', heartbeatNote: 'Write to the board.' }],
  goals: [{ id: 'g', title: 'Ship it', done: 'People use it', status: 'active', owner: 'Lead' }],
  tasks: [
    { id: 'c', title: 'Third', detail: 'Do c', status: 'todo', assignee: 'Builder', dependsOn: ['b', 'old'], parent: 'b', reviewer: 'Lead', goal: 'g', priority: 1 },
    { id: 'b', title: 'Second', detail: 'Do b', status: 'review', assignee: 'Builder', reviewer: 'Lead', note: 'Tests pass.' },
    { id: 'old', title: 'First', detail: 'Did a', status: 'done', assignee: 'Builder' },
    { id: 'gone', title: 'Dropped', detail: '', status: 'cancelled', assignee: 'Nobody' },
  ],
});
const options = { name: 'Test company', project: 'Yard', chief: 'Lead', gate: '/gate.mjs', cwd: '/work', models: { Lead: 'opus' }, readFirst: ['/rules/HANDBOOK.md', '/company/COMPASS.md'] };

function paperclip() {
  const calls = []; let n = 0;
  const api = async (method, path, body) => {
    calls.push({ method, path, body });
    if (path.endsWith('/triggers')) return { trigger: { id: `x${++n}` } };
    return { id: `x${++n}`, ...body };
  };
  const made = (kind) => calls.filter((c) => c.method === 'POST' && c.path.endsWith(`/${kind}`)).map((c) => c.body);
  return { api, calls, made };
}
const loaded = async (b = board()) => { const p = paperclip(); const map = await load(b, options, p.api); return { ...p, map }; };

test('supervisors are made before their people, and the owner is nobody\'s agent', async () => {
  const { made, map } = await loaded();
  assert.deepEqual(made('agents').map((a) => a.name), ['Lead', 'Builder', 'Tide']);
  assert.equal(made('agents')[0].reportsTo, null);
  assert.equal(made('agents')[1].reportsTo, map.agents.Lead);
  assert.equal(made('agents')[0].role, 'ceo');
});
test('agents start through the gate, on the plan, with their own model', async () => {
  const [lead, builder] = (await loaded()).made('agents');
  assert.equal(lead.adapterConfig.command, '/gate.mjs');
  assert.equal(lead.adapterConfig.model, 'opus');
  assert.equal(builder.adapterConfig.model, 'sonnet');
  assert.equal(builder.adapterConfig.env.ANTHROPIC_API_KEY, '');
});
test('soul and heartbeat become each agent\'s own files, and shared files are named', async () => {
  const { calls, map } = await loaded();
  const files = (name) => Object.fromEntries(calls.filter((c) => c.method === 'PUT' && c.path.includes(map.agents[name])).map((c) => [c.body.path, c.body.content]));
  assert.equal(files('Builder')['SOUL.md'], 'Stone by stone.');
  assert.equal(files('Builder')['HEARTBEAT.md'], 'Look, build, report.');
  assert.match(files('Builder')['AGENTS.md'], /You build\.[^]*\/rules\/HANDBOOK\.md, \/company\/COMPASS\.md[^]*SOUL\.md, HEARTBEAT\.md/);
  assert.doesNotMatch(files('Lead')['AGENTS.md'], /SOUL\.md/);
  // heartbeatNote explains how to use the board, which does not exist in Paperclip
  assert.ok(!('HEARTBEAT.md' in files('Lead')));
});
test('after loading, nothing can wake: agents paused, tasks parked, schedules off', async () => {
  const { calls, made, map } = await loaded();
  for (const id of Object.values(map.agents)) assert.ok(calls.some((c) => c.path === `/agents/${id}/pause`));
  assert.ok(made('issues').every((i) => ['backlog', 'done', 'cancelled'].includes(i.status)));
  assert.ok(made('triggers').every((t) => t.enabled === false));
  const lastAgentPause = calls.findLastIndex((c) => c.path.endsWith('/pause'));
  assert.ok(lastAgentPause < calls.findIndex((c) => c.path.endsWith('/issues')));
});
test('tasks keep their links, reviewer, goal, history and notes', async () => {
  const { made, map } = await loaded();
  const by = Object.fromEntries(made('issues').map((i) => [i.title, i]));
  assert.deepEqual(by.Third.blockedByIssueIds, [map.tasks.b, map.tasks.old]);
  assert.equal(by.Third.parentId, map.tasks.b);
  assert.equal(by.Third.goalId, map.goals.g);
  assert.equal(by.Third.priority, 'critical');
  assert.equal(by.Third.executionPolicy.stages[0].participants[0].agentId, map.agents.Lead);
  assert.match(by.Second.description, /Do b[^]*Tests pass\./);
  assert.match(by.Second.description, /waiting for review/i);
  assert.equal(by.First.status, 'done');
  assert.equal(by.Dropped.assigneeAgentId, null);
});
test('open tasks whose agent is not in the export are named', async () => {
  const b = board(); b.tasks[0].assignee = 'Newcomer';
  assert.deepEqual((await loaded(b)).map.withoutAgent, ['Third (Newcomer)']);
  assert.deepEqual((await loaded()).map.withoutAgent, []);
});
test('schedules are carried over', async () => {
  assert.deepEqual((await loaded()).made('triggers').map((t) => [t.cronExpression, t.timezone]), [['34 3,15 * * *', 'UTC'], ['51 * * * *', 'UTC']]);
});
test('tasks or agents that wait for each other in a circle are refused before anything is made', async () => {
  const b = board(); b.tasks[1].dependsOn = ['c'];
  const p = paperclip();
  await assert.rejects(load(b, options, p.api), /circle/);
  assert.deepEqual(p.calls, []);
});
test('an unknown supervisor is refused before anything is made', async () => {
  const b = board(); b.agents[0].reportsTo = 'Ghost';
  const p = paperclip();
  await assert.rejects(load(b, options, p.api), /Ghost/);
  assert.deepEqual(p.calls, []);
});
test('start wakes the agents first, then opens tasks, blockers first, then schedules', async () => {
  const { map } = await loaded(); const p = paperclip();
  await start(map, p.api);
  const steps = p.calls.map((c) => [c.path, c.body?.status ?? c.body?.enabled ?? null]);
  assert.deepEqual(steps, [
    ...Object.values(map.agents).map((id) => [`/agents/${id}/resume`, null]),
    [`/issues/${map.tasks.b}`, 'todo'], [`/issues/${map.tasks.c}`, 'todo'],
    ...map.triggers.map((id) => [`/routine-triggers/${id}`, true]),
  ]);
});

test('the owner approves by one link, and the key is given back afterwards, also after a failure', async () => {
  for (const fails of [false, true]) {
    const calls = []; const said = []; let asked = 0;
    const call = (key) => async (method, path) => {
      calls.push([key, method, path]);
      if (path === '/cli-auth/challenges') return { boardApiToken: 'k1', approvalPath: '/cli-auth/c1?token=t', pollPath: '/cli-auth/challenges/c1', token: 't' };
      if (path.startsWith('/cli-auth/challenges/c1')) return { status: ++asked < 3 ? 'pending' : 'approved' };
      return {};
    };
    const work = withOwner(call, async (api) => { await api('POST', '/work'); if (fails) throw new Error('broke'); }, { page: 'http://localhost:3100', say: (t) => said.push(t), waitMs: 1 });
    if (fails) await assert.rejects(work, /broke/); else await work;
    assert.match(said[0], /http:\/\/localhost:3100\/cli-auth\/c1\?token=t/);
    assert.deepEqual(calls.slice(-2), [['k1', 'POST', '/work'], ['k1', 'POST', '/cli-auth/revoke-current']]);
  }
});
test('when the owner says no, nothing is done', async () => {
  const call = () => async (_method, path) => (path === '/cli-auth/challenges' ? { boardApiToken: 'k', approvalPath: '/x', pollPath: '/p', token: 't' } : { status: 'cancelled' });
  await assert.rejects(withOwner(call, () => assert.fail('must not run'), { page: '', say: () => {}, waitMs: 1 }), /not approved/);
});
