import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followRules } from './src/rules.js';

function company({ pushFails = false } = {}) {
  const handlers = {}; const woken = []; const sent = []; const warned = []; const kept = new Map();
  const issues = {
    t1: { id: 't1', title: 'Draw the lot', assigneeAgentId: 'builder' },
    t2: { id: 't2', title: 'Plan', assigneeAgentId: 'chief' },
  };
  const agents = { builder: { name: 'Builder', reportsTo: 'lead' }, chief: { name: 'Chief', reportsTo: null } };
  const id = (key) => `${key.scopeId}/${key.stateKey}`;
  followRules({
    events: { on: (name, handler) => { handlers[name] = handler; } },
    issues: { get: async (issue) => issues[issue] ?? null },
    agents: {
      get: async (agent) => agents[agent] ?? null,
      invoke: async (agent, _company, options) => { woken.push([agent, options.prompt]); },
    },
    state: {
      get: async (key) => kept.get(id(key)) ?? null,
      set: async (key, value) => { kept.set(id(key), value); },
      delete: async (key) => { kept.delete(id(key)); },
    },
    logger: { warn: (text) => warned.push(text) },
  }, async (...call) => { if (pushFails) throw new Error('down'); sent.push(call); return { json: async () => ({ outcome: 'sent' }) }; });
  const change = (entityId, status) => handlers['issue.updated']({ entityId, companyId: 'c', payload: { status } });
  const approval = () => handlers['approval.created']({ entityId: 'a', companyId: 'c', payload: { type: 'secret plan' } });
  return { change, approval, woken, sent, warned };
}

test('a finished task wakes the supervisor of whoever did it', async () => {
  const c = company();
  await c.change('t1', 'done');
  assert.equal(c.woken.length, 1);
  assert.equal(c.woken[0][0], 'lead');
  assert.match(c.woken[0][1], /Builder finished "Draw the lot"/);
});
test('other changes wake nobody', async () => {
  const c = company();
  await c.change('t1', 'in_progress');
  await c.change('t1', undefined);
  assert.deepEqual(c.woken, []);
});
test('one finish is reported once, and a task opened again is reported again', async () => {
  const c = company();
  await c.change('t1', 'done');
  await c.change('t1', 'done');
  assert.equal(c.woken.length, 1);
  await c.change('t1', 'todo');
  await c.change('t1', 'done');
  assert.equal(c.woken.length, 2);
});
test('an agent without a supervisor, or a missing task, wakes nobody', async () => {
  const c = company();
  await c.change('t2', 'done');
  await c.change('gone', 'done');
  assert.deepEqual(c.woken, []);
});
test('an approval asks the way out for an alert, without any detail', async () => {
  const c = company();
  await c.approval();
  assert.deepEqual(c.sent, [['http://way-out:8118/alert', { method: 'POST' }]]);
});
test('a failed alert is noted and breaks nothing', async () => {
  const c = company({ pushFails: true });
  await c.approval();
  assert.match(c.warned[0], /down/);
});
