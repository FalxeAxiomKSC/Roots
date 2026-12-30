#!/usr/bin/env node
// Makes the company's folder from an export of the board: the product as a git repository, what was
// read and learned, and the board's messages as a record.
//   node pack.mjs <export folder> <new company folder> <product id>
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const AUTHOR = ['-c', 'user.name=Roots agent', '-c', 'user.email=agent@example.com'];
const byTime = (a, b) => (a.at || '').localeCompare(b.at || '');
const name = (who) => who || 'nobody';

function makeRepository(folder, product, code, patches) {
  const parts = code.filter((c) => c.part && c.id.startsWith(`${product}-`)).sort((a, b) => a.part - b.part);
  const raw = Buffer.from(parts.map((p) => p.data).join(''), 'base64');
  if (!parts.length || parts.length !== parts[0].of || createHash('sha256').update(raw).digest('hex') !== parts[0].sha256) {
    throw new Error(`the saved copy of ${product} is damaged or incomplete`);
  }
  mkdirSync(folder);
  const git = (args, input) => execFileSync('git', [...AUTHOR, ...args], { cwd: folder, input, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8' });
  execFileSync('tar', ['xJf', '-', '-C', folder], { input: raw });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'Roots agent']); git(['config', 'user.email', 'agent@example.com']);
  git(['add', '-A', '-f']); // the saved copy holds only what belongs, also where the ignore list says otherwise
  git(['commit', '-qm', 'base']); git(['tag', 'board-base']);
  const ours = patches.filter((p) => p.product === product).sort(byTime);
  for (const patch of ours.filter((p) => p.state === 'accepted')) git(['am', '-q', '--keep-cr'], patch.text);
  for (const patch of ours.filter((p) => p.state === 'ready')) {
    git(['switch', '-q', '-c', `waiting/${patch.id}`, 'main']);
    git(['am', '-q', '--keep-cr'], patch.text);
    git(['switch', '-q', 'main']);
  }
  return ours.filter((p) => p.state !== 'rejected').length;
}

const source = (s) => (typeof s === 'string' ? s : [s.cite || s.title, s.url || s.link].filter(Boolean).join(' '));

export function pack(from, to, product) {
  if (existsSync(to)) throw new Error(`${to} exists already; choose a new folder`);
  const read = (file) => readFileSync(join(from, `${file}.jsonl`), 'utf8').split('\n').filter((l) => l.trim())
    .map((l) => JSON.parse(l)).map(({ id, data }) => ({ ...data, id }));
  // Built aside first, so a failure leaves no half-made company folder.
  const check = mkdtempSync(join(tmpdir(), 'pack-check-'));
  try { makeRepository(join(check, 'try'), product, read('code'), read('patches')); } finally { rmSync(check, { recursive: true, force: true }); }

  for (const folder of ['', 'work', 'findings', 'board-history', 'way-out', 'way-out/pages']) mkdirSync(join(to, folder), { recursive: true });
  const write = (file, text) => writeFileSync(join(to, file), `${text.trim()}\n`);
  const patches = makeRepository(join(to, product), product, read('code'), read('patches'));

  const control = Object.fromEntries(read('control').map((c) => [c.id, c.text]));
  write('COMPASS.md', control.compass || 'There is no compass yet.');
  write('GOAL.md', control.goal || '');

  const findings = read('findings');
  for (const f of findings) {
    write(`findings/${f.id}.md`, [`# ${f.title}`, f.what, `What it means for us: ${f.soWhat}`, `Confidence: ${f.confidence}`,
      `Sources:\n${(f.sources || []).map((s) => `- ${source(s)}`).join('\n')}`, `Found: ${f.at}`].join('\n\n'));
  }
  const messages = read('feed').sort(byTime);
  write('board-history/messages.md', messages.map((m) => `## ${m.at} ${name(m.from)} to ${name(m.to)}${m.task ? ` (${m.task})` : ''}\n\n${m.text}`).join('\n\n'));
  write('board-history/questions.md', read('asks').sort(byTime).map((a) => `## ${a.at} ${name(a.from)}: ${a.question}\n\n${a.answer || `Not answered (${a.status}).`}`).join('\n\n'));

  const pages = read('pages').filter((p) => p.status === 200);
  for (const p of pages) {
    const file = `${createHash('sha256').update(new URL(p.url).href).digest('hex').slice(0, 24)}.json`;
    writeFileSync(join(to, 'way-out/pages', file), JSON.stringify({ outcome: 'page', url: p.url, finalUrl: p.finalUrl, at: p.at, text: p.text }));
  }
  writeFileSync(join(to, 'way-out/sites.json'), JSON.stringify(Object.fromEntries(read('limits').map((l) => [l.host, {
    stops: l.stops || 0, why: l.why, day: l.day, count: l.count || 0, ...(l.stoppedUntil && { until: Date.parse(l.stoppedUntil) }),
  }]))));
  return { patches, findings: findings.length, messages: messages.length, pages: pages.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [from, to, product] = process.argv.slice(2);
  if (!product) { console.error('Use: pack.mjs <export folder> <new company folder> <product id>'); process.exit(2); }
  const done = pack(from, to, product);
  console.log(`Packed: ${done.patches} patches, ${done.findings} findings, ${done.messages} messages, ${done.pages} pages.`);
}
