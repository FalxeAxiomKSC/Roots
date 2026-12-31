// Says in plain words why agents wait. It changes nothing.
import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { aheadHours, WINDOW_HOLD, WINDOW_SLOWER } from './pace.mjs';

const STATE = process.env.ROOTS_STATE_DIR || join(homedir(), '.roots-plan-gate');
const read = (file) => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
const json = (name) => { try { return JSON.parse(read(join(STATE, name))); } catch { return null; } };
const percent = (part) => `${Math.round(part * 100)}%`;

const processes = readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map((pid) => {
  const stat = read(`/proc/${pid}/stat`);
  return { pid, parent: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1], command: read(`/proc/${pid}/cmdline`) };
});
const gates = processes.filter(({ command }) => /gate\.mjs\0/.test(command)).map(({ pid }) => pid);
const working = gates.filter((pid) => processes.some(({ parent }) => parent === pid));
let files = [];
try { files = readdirSync(STATE); } catch { /* nothing has started yet */ }
const slots = files.filter((name) => /^slot-\d+$/.test(name)).map((name) => read(join(STATE, name)).split(' ')[0]);
const taken = slots.filter((pid) => working.includes(pid)).length;

const plan = json('plan.json');
if (!plan) console.log('Plan: not read yet.');
else {
  const minutes = Math.round((Date.now() - plan.at) / 60_000);
  console.log(plan.failed ? `Plan: could not be read, ${minutes} minutes ago. Nothing starts until it can.`
    : `Plan, read ${minutes} minutes ago: 5-hour limit ${percent(plan.fiveHour)}, week ${percent(plan.week)}.`);
  if (plan.perCost) console.log(`Of the week the agents used ${percent(plan.agents)} and may use ${percent(plan.limit)}; the owner used about ${percent(plan.owner)}.`);
  else if (!plan.failed) console.log('Not known yet: how much of the week the owner used. Until then all of it counts as the agents\' own.' + (plan.unread ? ` What each run used cannot be read: ${plan.unread}` : ''));
}
const from = { owner: 'set by the owner', standard: 'the standard, nothing is set', damaged: 'the standard, because plan-shares.json makes no sense' };
if (plan?.limitsFrom) console.log(`Limits: ${from[plan.limitsFrom]}. In the 5-hour window agents start until ${percent(plan.windowLimit)}.`);
console.log(`Hours ahead of the week's pace: ${aheadHours(json('pace.json'), Date.now() / 1000).toFixed(1)} (one at a time from 3, waiting from 5)`);
console.log(`Minutes ahead of the 5-hour window's pace: ${Math.round(aheadHours(json('window-pace.json'), Date.now() / 1000) * 60)} (one at a time from ${WINDOW_SLOWER * 60}, waiting from ${WINDOW_HOLD * 60})`);
console.log(`Agents started by Paperclip: ${gates.length}`);
console.log(`Places taken by agents at work: ${taken}`);
console.log(`Places blocked by left-over markers: ${slots.length - taken}`);
