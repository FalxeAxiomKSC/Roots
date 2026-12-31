#!/usr/bin/env node
// The only way out of the company's container.
//  - A proxy that connects to a short list of hosts the work cannot do without.
//  - POST /alert sends the owner's phone one fixed sentence. It passes through an outside service, so it says nothing
//    about the company, and nothing an agent sends along goes with it.
//  - GET /read?url=... reads one page of an approved site: slowly, with daily limits, obeying robots.txt,
//    and leaving a site alone after any sign of refusal. Pages are kept, so no page is asked for twice.
//  - GET /sites lists the approved sites. The owner's changes to that list count at once, without a restart.
// Nothing here can be switched off by an agent: the lists are in a file only the owner can change.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const NAME = 'RootsPlantResearch';
const DAY = 86_400_000;
const GAP = 15_000;
const LONGEST_DELAY = 90_000;
const PER_SITE_A_DAY = 40;
const ALL_SITES_A_DAY = 100;
const KEEP = 90 * DAY;
const MAX_BYTES = 3_000_000;
const ALERT_GAP = 10 * 60_000;
const REST = [DAY, 7 * DAY, Infinity]; // after the first, second and third refusal
const REFUSALS = new Set([401, 403, 406, 418, 429]);
const ROBOT_CHECK = /captcha|cf-chl|unusual traffic|access denied|too many requests/i;

function save(file, value) {
  writeFileSync(`${file}.new`, JSON.stringify(value));
  renameSync(`${file}.new`, file);
}

// The approved sites as the owner's file has them right now. While the file is being written, the last good list holds.
export function readSources(file) {
  let good = [];
  return () => {
    try {
      const { sources } = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(sources)) good = sources;
    } catch { /* half written */ }
    return good;
  };
}

// The group for our own name counts if there is one, else the one for everybody.
export function readRobots(text) {
  const groups = []; let group; let naming = false;
  for (const line of text.split(/\r?\n/)) {
    const [, key, value] = line.replace(/#.*/, '').match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/) || [];
    if (!key) continue;
    const word = key.toLowerCase();
    if (word === 'user-agent') {
      if (!naming) groups.push(group = { names: [], rules: [], delay: 0 });
      group.names.push(value.toLowerCase());
      naming = true;
      continue;
    }
    naming = false;
    if (!group) continue;
    if (word === 'crawl-delay') group.delay = Number(value) * 1000 || 0;
    if ((word === 'allow' || word === 'disallow') && value) group.rules.push({ allow: word === 'allow', path: value });
  }
  const ours = groups.filter((g) => g.names.some((n) => n !== '*' && NAME.toLowerCase().includes(n)));
  const mine = ours.length ? ours : groups.filter((g) => g.names.includes('*'));
  return { rules: mine.flatMap((g) => g.rules), delay: Math.max(0, ...mine.map((g) => g.delay)) };
}

const matches = (rule, path) => new RegExp(`^${rule.path.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\$(?!$)/g, '\\$')}`).test(path);
function mayRead({ rules }, path) {
  const [best] = rules.filter((rule) => matches(rule, path)).sort((a, b) => b.path.length - a.path.length || b.allow - a.allow);
  return !best || best.allow;
}

export function createReader({ sources, folder, visit, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  mkdirSync(join(folder, 'pages'), { recursive: true });
  const stateFile = join(folder, 'sites.json');
  const load = () => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {});
  const fail = (outcome, why) => Object.assign(new Error(why), { outcome });
  const pageFile = (url) => join(folder, 'pages', `${createHash('sha256').update(url).digest('hex').slice(0, 24)}.json`);

  function check(address) {
    let url;
    try { url = new URL(address); } catch { throw fail('refused', 'this is not a web address'); }
    if (url.protocol !== 'https:' || url.port || url.username || url.password) throw fail('refused', 'only plain https addresses are read');
    if (!(typeof sources === 'function' ? sources() : sources).includes(url.hostname)) throw fail('refused', `${url.hostname} is not an approved site; ask the owner`);
    url.hash = '';
    return url;
  }

  async function go(url, delay) {
    const host = url.hostname; const sites = load();
    const site = sites[host] ??= { stops: 0 };
    const today = new Date(now()).toISOString().slice(0, 10);
    if (site.stops && (site.stops >= REST.length || now() < site.until)) throw fail('stopped', `${host} is resting: ${site.why}`);
    const used = (s) => (s.day === today ? s.count : 0);
    if (used(site) >= PER_SITE_A_DAY || Object.values(sites).reduce((n, s) => n + used(s), 0) >= ALL_SITES_A_DAY) throw fail('later', 'the limit for today is reached; ask again tomorrow');
    const pause = (site.last ?? -Infinity) + Math.max(GAP, delay) - now();
    if (pause > 0) await sleep(pause);
    const keep = (more) => { Object.assign(site, more); save(stateFile, sites); };
    keep({ day: today, count: used(site) + 1, last: now() });
    const stop = (why) => {
      const stops = site.stops + 1;
      keep({ stops, why, last: now(), until: now() + Math.min(REST[stops - 1] ?? Infinity, 100 * 365 * DAY) });
      return fail('stopped', `${host} is left alone from now on for a while: ${why}`);
    };
    let answer;
    try { answer = await visit(url.href); } catch (error) { throw error.outcome ? error : stop(`no answer (${error.message})`); }
    keep({ last: now() });
    if (REFUSALS.has(answer.status) || answer.status >= 500) throw stop(`it answered ${answer.status}`);
    if (answer.body.length < 60_000 && ROBOT_CHECK.test(answer.body)) throw stop('it showed a robot check');
    return answer;
  }

  const robots = new Map();
  async function rules(url) {
    const known = robots.get(url.hostname);
    if (known && now() - known.at < DAY) return known;
    const { status, body } = await go(new URL('/robots.txt', url), 0);
    const found = { at: now(), ...readRobots(status === 200 && !/<html/i.test(body.slice(0, 500)) ? body : '') };
    robots.set(url.hostname, found);
    return found;
  }

  async function read(address) {
    let url = check(address); const file = pageFile(url.href);
    if (existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (now() - Date.parse(saved.at) < KEEP) return saved;
    }
    const first = url.href;
    for (let hop = 0; hop < 4; hop++) {
      const rule = await rules(url);
      if (!mayRead(rule, url.pathname + url.search)) throw fail('refused', `robots.txt of ${url.hostname} does not allow this page`);
      if (rule.delay > LONGEST_DELAY) throw fail('refused', `${url.hostname} asks for too long a wait between visits`);
      const { status, body, location } = await go(url, rule.delay);
      if (status >= 300 && status < 400 && location) { url = check(new URL(location, url).href); continue; }
      if (status !== 200) throw fail('missing', `it answered ${status}`);
      const page = { outcome: 'page', url: first, finalUrl: url.href, at: new Date(now()).toISOString(), text: body };
      save(file, page);
      return page;
    }
    throw fail('refused', 'too many redirects');
  }

  let line = Promise.resolve(); // one visit at a time, whoever asks
  return (address) => {
    const turn = line.then(() => read(address)).catch((error) => {
      if (!error.outcome) throw error;
      return { outcome: error.outcome, why: error.message };
    });
    line = turn.catch(() => {});
    return turn;
  };
}

export async function visitSite(url) {
  const answer = await fetch(url, { redirect: 'manual', headers: { 'user-agent': NAME }, signal: AbortSignal.timeout(40_000) });
  const parts = []; let size = 0;
  for await (const part of answer.body ?? []) {
    size += part.length;
    if (size > MAX_BYTES) throw Object.assign(new Error('this page is too large'), { outcome: 'refused' });
    parts.push(part);
  }
  return { status: answer.status, location: answer.headers.get('location'), body: Buffer.concat(parts).toString('utf8') };
}

export function createAlert({ url, send = fetch, now = Date.now, later = setTimeout }) {
  let last = -Infinity; let waiting = false;
  return async function alert() {
    if (!url) return { outcome: 'off' };
    const pause = last + ALERT_GAP - now();
    if (pause > 0) {
      if (!waiting) later(() => { waiting = false; return alert(); }, pause);
      waiting = true;
      return { outcome: 'later' };
    }
    const before = last; last = now();
    try {
      const answer = await send(url, { method: 'POST', body: 'Your company has a question for you.', signal: AbortSignal.timeout(20_000) });
      if (answer.ok) return { outcome: 'sent' };
      last = before; return { outcome: 'failed', why: `it answered ${answer.status}` };
    } catch (error) { last = before; return { outcome: 'failed', why: error.message }; }
  };
}

export function serve({ open, read, alert, sources = () => [], dial = (host, port) => connect(port, host) }) {
  const server = http.createServer(async (request, response) => {
    const reply = (status, value) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (request.method === 'POST' && request.url === '/alert' && alert) return reply(200, await alert());
    if (request.method === 'GET' && request.url === '/sites') return reply(200, { sites: sources() });
    if (request.method !== 'GET' || !request.url.startsWith('/read?')) return reply(403, { outcome: 'refused', why: 'only /read?url=... and /sites are offered here' });
    try {
      reply(200, await read(new URL(request.url, 'http://x').searchParams.get('url') || ''));
    } catch (error) {
      reply(500, { outcome: 'failed', why: error.message });
    }
  });
  server.on('connect', (request, socket) => {
    const [host, port] = request.url.split(':');
    socket.on('error', () => {});
    if (port !== '443' || !open.includes(host)) return socket.end('HTTP/1.1 403 Not on the list\r\n\r\n');
    const far = dial(host, 443);
    far.once('connect', () => { socket.write('HTTP/1.1 200 Connected\r\n\r\n'); far.pipe(socket); socket.pipe(far); });
    far.on('error', () => socket.destroy()); far.on('close', () => socket.destroy()); socket.on('close', () => far.destroy());
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { open, company, alerts } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const sources = readSources(process.argv[2]);
  const read = createReader({ sources, folder: process.argv[3], visit: visitSite });
  serve({ open, read, sources, alert: createAlert({ url: alerts }) }).listen(8118, () => console.log(`Way out: ${open.length} open hosts, ${sources().length} source sites. Phone alerts ${alerts ? 'on' : 'off'}.`));
  // The company's own page has no other road in, because its network has no road out.
  if (company) createServer((near) => {
    const far = connect(company.port, company.host);
    near.on('error', () => far.destroy()); far.on('error', () => near.destroy());
    near.pipe(far).pipe(near);
  }).listen(3100);
}
