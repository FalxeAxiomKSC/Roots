#!/usr/bin/env node
// Moves a company from the board (an export of its documents) into Paperclip.
//   node move.mjs load <export folder> <options.json> <map.json>    everything arrives asleep
//   node move.mjs start <map.json>                                  wakes it, on the owner's word
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const OWNER = 'You';
const PRIORITIES = ['critical', 'high', 'medium', 'low'];
const ENDED = ['done', 'cancelled'];

// Puts everything after what it needs. Refuses circles and, when strict, names that do not exist.
function inOrder(items, key, needs, strict) {
  const byKey = new Map(items.map((item) => [key(item), item]));
  const sorted = []; const state = new Map();
  const visit = (item) => {
    const name = key(item);
    if (state.get(name) === 'placed') return;
    if (state.get(name)) throw new Error(`"${name}" waits for itself in a circle`);
    state.set(name, 'visiting');
    for (const need of needs(item)) {
      if (byKey.has(need)) visit(byKey.get(need));
      else if (strict) throw new Error(`"${name}" needs "${need}", which is not in the export`);
    }
    state.set(name, 'placed');
    sorted.push(item);
  };
  items.forEach(visit);
  return sorted;
}

function instructions(agent, playbook = {}, readFirst = []) {
  const own = Object.entries({ 'SOUL.md': playbook.soul, 'HEARTBEAT.md': playbook.heartbeat }).filter(([, text]) => text);
  const lines = [`You are ${agent.name}. ${agent.role}`];
  if (readFirst.length) lines.push(`At the start of every wake read ${readFirst.join(', ')}.`);
  if (own.length) lines.push(`Then read ${own.map(([name]) => name).join(', ')} beside this file.`);
  return [['AGENTS.md', lines.join('\n\n')], ...own];
}

function describe(task) {
  const parts = [task.detail];
  if (task.status === 'review') parts.push(`At the move this was finished and waiting for review by ${task.reviewer}. Check it, then hand it over.`);
  if (task.note) parts.push(`Notes from the board:\n\n${task.note}`);
  return parts.filter(Boolean).join('\n\n');
}

export async function load(board, options, api) {
  const agents = inOrder(board.agents, (a) => a.name, (a) => (a.reportsTo && a.reportsTo !== OWNER ? [a.reportsTo] : []), true);
  const links = (task) => [...(task.dependsOn || []), ...(task.parent ? [task.parent] : [])];
  const tasks = inOrder(board.tasks, (t) => t.id, links, false);
  const playbooks = Object.fromEntries(board.playbooks.map((p) => [p.id, p]));

  const company = (await api('POST', '/companies', { name: options.name })).id;
  const map = { company, project: null, agents: {}, goals: {}, tasks: {}, open: [], withoutAgent: [], triggers: [] };

  for (const agent of agents) {
    const { id } = await api('POST', `/companies/${company}/agents`, {
      name: agent.name, title: agent.title, capabilities: agent.role,
      role: agent.name === options.chief ? 'ceo' : options.roles?.[agent.name] || 'general',
      reportsTo: map.agents[agent.reportsTo] || null,
      adapterType: 'claude_local',
      adapterConfig: {
        command: options.gate, cwd: options.cwd, model: options.models?.[agent.name] || 'sonnet',
        env: { ANTHROPIC_API_KEY: '', ...options.env },
      },
      runtimeConfig: { heartbeat: { enabled: false, intervalSec: 0, wakeOnDemand: true, maxConcurrentRuns: 1 } },
    });
    map.agents[agent.name] = id;
    await api('POST', `/agents/${id}/pause`);
    for (const [path, content] of instructions(agent, playbooks[agent.id], options.readFirst)) {
      await api('PUT', `/agents/${id}/instructions-bundle/file`, { path, content });
    }
  }

  for (const goal of board.goals) {
    map.goals[goal.id] = (await api('POST', `/companies/${company}/goals`, {
      title: goal.title, description: goal.done, level: 'company',
      status: goal.status === 'active' ? 'active' : 'planned', ownerAgentId: map.agents[goal.owner] || null,
    })).id;
  }
  map.project = (await api('POST', `/companies/${company}/projects`, { name: options.project, status: 'in_progress' })).id;

  for (const task of tasks) {
    const reviewer = map.agents[task.reviewer];
    const ended = ENDED.includes(task.status);
    map.tasks[task.id] = (await api('POST', `/companies/${company}/issues`, {
      title: task.title, description: describe(task), projectId: map.project,
      status: ended ? task.status : 'backlog',
      priority: PRIORITIES[Math.min(Math.max(task.priority || 3, 1), 4) - 1],
      assigneeAgentId: map.agents[task.assignee] || null, goalId: map.goals[task.goal] || null,
      parentId: map.tasks[task.parent] || null,
      blockedByIssueIds: (task.dependsOn || []).map((id) => map.tasks[id]).filter(Boolean),
      ...(reviewer && !ended && { executionPolicy: { stages: [{ type: 'approval', participants: [{ type: 'agent', agentId: reviewer }] }] } }),
    })).id;
    if (ended) continue;
    map.open.push(map.tasks[task.id]);
    if (!map.agents[task.assignee]) map.withoutAgent.push(`${task.title} (${task.assignee || 'nobody'})`);
  }

  for (const agent of board.agents.filter((a) => a.schedule)) {
    const { hours, minute } = agent.schedule;
    const routine = await api('POST', `/companies/${company}/routines`, {
      title: `${agent.name}: regular wake`, description: 'Follow your HEARTBEAT.md.',
      assigneeAgentId: map.agents[agent.name], projectId: map.project,
    });
    const { trigger } = await api('POST', `/routines/${routine.id}/triggers`, {
      kind: 'schedule', timezone: 'UTC', enabled: false,
      cronExpression: `${minute} ${hours.length === 24 ? '*' : hours.join(',')} * * *`,
    });
    map.triggers.push(trigger.id);
  }
  return map;
}

export async function start(map, api) {
  for (const id of Object.values(map.agents)) await api('POST', `/agents/${id}/resume`);
  for (const id of map.open) await api('PATCH', `/issues/${id}`, { status: 'todo' });
  for (const id of map.triggers) await api('PATCH', `/routine-triggers/${id}`, { enabled: true });
}

export function readExport(folder) {
  const read = (name) => readFileSync(join(folder, `${name}.jsonl`), 'utf8').split('\n').filter((line) => line.trim())
    .map((line) => JSON.parse(line)).map(({ id, data }) => ({ ...data, id }));
  return { agents: read('agents'), playbooks: read('playbooks'), goals: read('goals'), tasks: read('tasks') };
}

const BASE = process.env.PAPERCLIP_API_URL || 'http://127.0.0.1:3100';
const connect = (key) => async (method, path, body) => {
  const headers = { 'content-type': 'application/json', ...(key && { authorization: `Bearer ${key}` }) };
  const answer = await fetch(`${BASE}/api${path}`, { method, headers, body: body && JSON.stringify(body) });
  const text = await answer.text();
  if (!answer.ok) throw new Error(`${method} ${path}: ${answer.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};

// The owner approves in the browser, and the key works only until this command ends.
export async function withOwner(call, work, { page, say, waitMs = 2000 }) {
  const asked = await call()('POST', '/cli-auth/challenges', { command: 'Start the company', clientName: 'move-company' });
  say(`Open this link and approve:\n${page}${asked.approvalPath}`);
  let status = 'pending';
  while (status === 'pending') {
    await new Promise((done) => setTimeout(done, waitMs));
    ({ status } = await call()('GET', `${asked.pollPath}?token=${encodeURIComponent(asked.token)}`));
  }
  if (status !== 'approved') throw new Error(`not approved (${status}); nothing was changed`);
  const api = call(asked.boardApiToken);
  try { return await work(api); } finally { await api('POST', '/cli-auth/revoke-current'); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...files] = process.argv.slice(2);
  if (command === 'load' && files.length === 3) {
    const [folder, optionsFile, mapFile] = files;
    if (existsSync(mapFile)) throw new Error(`${mapFile} exists: this company was loaded before`);
    const options = JSON.parse(readFileSync(optionsFile, 'utf8'));
    const map = await load(readExport(folder), options, connect());
    writeFileSync(mapFile, JSON.stringify(map, null, 2));
    console.log(`Loaded asleep: ${Object.keys(map.agents).length} agents, ${Object.keys(map.goals).length} goals, ${Object.keys(map.tasks).length} tasks (${map.open.length} open), ${map.triggers.length} schedules.`);
    if (map.withoutAgent.length) console.log(`Open tasks whose agent is not in the export: ${map.withoutAgent.join('; ')}`);
  } else if (command === 'start' && files.length === 1) {
    const map = JSON.parse(readFileSync(files[0], 'utf8'));
    await withOwner(connect, (api) => start(map, api), { page: process.env.PAPERCLIP_PUBLIC_URL || BASE, say: console.log });
    console.log('Started.');
  } else {
    console.error('Use: move.mjs load <export folder> <options.json> <map.json>, or move.mjs start <map.json>');
    process.exit(2);
  }
}
