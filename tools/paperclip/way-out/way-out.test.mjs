import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect, createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReader, serve, createAlert, readSources } from './way-out.mjs';
import { hostsIn } from './approved.mjs';

const DAY = 86_400_000;
function setup(answers = {}, folder = mkdtempSync(join(tmpdir(), 'out-'))) {
  const visits = []; const clock = { now: Date.parse('2026-01-01T00:00:00Z') };
  const make = () => createReader({
    sources: ['plants.example', 'water.example'], folder, now: () => clock.now,
    sleep: async (ms) => { clock.now += ms; },
    visit: async (url) => {
      visits.push({ url, at: clock.now });
      const answer = answers[url] ?? (url.endsWith('/robots.txt') ? { status: 404 } : { status: 200, body: `page ${url}` });
      if (answer instanceof Error) throw answer;
      return { body: '', ...answer };
    },
  });
  return { read: make(), again: make, visits, clock, folder };
}
const page = (n, host = 'plants.example') => `https://${host}/${n}`;
const code = async (promise) => (await promise).outcome;

test('an approved page is read once, then kept', async () => {
  const t = setup();
  const first = await t.read(page(1));
  assert.equal(first.outcome, 'page'); assert.equal(first.text, `page ${page(1)}`);
  await t.read(page(1)); await t.again()(page(1));
  assert.equal(t.visits.length, 2); // robots.txt and the page
  t.clock.now += 91 * DAY;
  await t.read(page(1));
  assert.equal(t.visits.filter((v) => v.url === page(1)).length, 2);
});
test('other sites, plain http and addresses with a sign-in are refused without a visit', async () => {
  const t = setup();
  for (const url of ['https://other.example/a', 'http://plants.example/a', 'https://me:pw@plants.example/a', 'https://plants.example:8443/a', 'nonsense']) assert.equal(await code(t.read(url)), 'refused');
  assert.equal(t.visits.length, 0);
});
test('visits to one site are at least 15 seconds apart, even when asked for together', async () => {
  const t = setup();
  await Promise.all([1, 2, 3].map((n) => t.read(page(n))));
  const at = t.visits.map((v) => v.at);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= 15_000);
});
test('robots.txt is obeyed, with its delay', async () => {
  const t = setup({ 'https://plants.example/robots.txt': { status: 200, body: 'User-agent: *\nCrawl-delay: 40\nDisallow: /private\nAllow: /private/open\nDisallow: /*.pdf$' } });
  assert.equal(await code(t.read(page('private/x'))), 'refused');
  assert.equal(await code(t.read(page('a.pdf'))), 'refused');
  assert.equal(await code(t.read(page('private/open'))), 'page');
  await t.read(page('b'));
  const at = t.visits.map((v) => v.at);
  assert.ok(at.at(-1) - at.at(-2) >= 40_000);
});
test('when robots.txt cannot be read, the site is left alone', async () => {
  const t = setup({ 'https://plants.example/robots.txt': { status: 503 } });
  assert.equal(await code(t.read(page(1))), 'stopped');
  assert.equal(t.visits.length, 1);
});
test('after a refusal a site rests a day, then a week, then until the owner opens it', async () => {
  const t = setup({ [page('no')]: { status: 429 } });
  assert.equal(await code(t.read(page('no'))), 'stopped');
  const n = t.visits.length;
  assert.equal(await code(t.again()(page('fine'))), 'stopped');
  assert.equal(t.visits.length, n);
  t.clock.now += DAY + 1; assert.equal(await code(t.read(page('no'))), 'stopped');
  t.clock.now += 2 * DAY; assert.equal(await code(t.read(page('fine'))), 'stopped');
  t.clock.now += 6 * DAY; assert.equal(await code(t.read(page('no'))), 'stopped');
  t.clock.now += 1000 * DAY; assert.equal(await code(t.read(page('fine'))), 'stopped');
  assert.equal(await code(t.read(page(1, 'water.example'))), 'page');
});
test('a robot check or a failed connection counts as a refusal', async () => {
  const t = setup({ [page('c')]: { status: 200, body: 'Please solve this CAPTCHA' }, [page('d', 'water.example')]: new Error('reset') });
  assert.equal(await code(t.read(page('c'))), 'stopped');
  assert.equal(await code(t.read(page('d', 'water.example'))), 'stopped');
});
test('at most 40 visits a day to one site, also after a restart', async () => {
  const t = setup();
  for (let i = 0; i < 39; i++) assert.equal(await code(t.read(page(i))), 'page');
  assert.equal(await code(t.again()(page('x'))), 'later');
  t.clock.now += DAY; assert.equal(await code(t.read(page('x'))), 'page');
});
test('a redirect is followed only to an approved site', async () => {
  const t = setup({ [page('a')]: { status: 302, location: page('b', 'water.example') }, [page('c')]: { status: 301, location: 'https://other.example/' } });
  assert.equal((await t.read(page('a'))).text, `page ${page('b', 'water.example')}`);
  assert.equal(await code(t.read(page('c'))), 'refused');
  assert.ok(!t.visits.some((v) => v.url.includes('other')));
});

const ask = (port, text) => new Promise((done) => {
  let out = ''; const s = connect(port, '127.0.0.1', () => s.write(text));
  s.on('data', (d) => { out += d; if (out.includes('\r\n\r\n')) { done(out); s.destroy(); } }); s.on('close', () => done(out)); s.on('error', () => done(out));
});
test('the proxy connects only to listed hosts, never to a source site', async () => {
  const tried = [];
  const far = createServer((s) => s.end('hello')).listen(0, '127.0.0.1'); await new Promise((r) => far.once('listening', r));
  const server = serve({ open: ['api.example'], read: async () => ({ outcome: 'page', text: 'words' }), dial: (host, port) => { tried.push(`${host}:${port}`); return connect(far.address().port, '127.0.0.1'); } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const { port } = server.address();
  assert.match(await ask(port, 'CONNECT api.example:443 HTTP/1.1\r\n\r\n'), /^HTTP\/1\.1 200/);
  for (const to of ['plants.example:443', 'api.example:22', 'x.api.example:443', '127.0.0.1:443']) assert.match(await ask(port, `CONNECT ${to} HTTP/1.1\r\n\r\n`), /^HTTP\/1\.1 403/);
  assert.match(await ask(port, 'GET http://plants.example/ HTTP/1.1\r\nHost: plants.example\r\nConnection: close\r\n\r\n'), /^HTTP\/1\.1 403/);
  assert.match(await (await fetch(`http://127.0.0.1:${port}/read?url=x`)).text(), /words/);
  assert.deepEqual(tried, ['api.example:443']);
  server.close(); server.closeAllConnections(); far.close();
});

test('an alert is always the same sentence, and at most one every ten minutes, and a second question is not lost', async () => {
  const sent = []; const clock = { now: 0 }; const waiting = [];
  const alert = createAlert({ url: 'https://push.example/secret', send: async (url, options) => { sent.push([url, options.body]); return { ok: true }; }, now: () => clock.now, later: (run, ms) => waiting.push([run, ms]) });
  const server = serve({ open: [], read: async () => ({}), alert });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const post = async () => (await fetch(`http://127.0.0.1:${server.address().port}/alert`, { method: 'POST', body: 'a secret from an agent' })).json();
  assert.deepEqual(await post(), { outcome: 'sent' });
  clock.now += 60_000;
  assert.deepEqual(await post(), { outcome: 'later' });
  assert.deepEqual(await post(), { outcome: 'later' });
  assert.equal(sent.length, 1);
  assert.deepEqual(waiting.map(([, ms]) => ms), [9 * 60_000]);
  clock.now += 9 * 60_000;
  await waiting[0][0]();
  assert.deepEqual(sent, Array(2).fill(['https://push.example/secret', 'Your company has a question for you.']));
  server.close(); server.closeAllConnections();
});
test('without an address no alert is sent, and a failed alert may be tried again', async () => {
  assert.deepEqual(await createAlert({ url: '', send: () => assert.fail('must not send') })(), { outcome: 'off' });
  let tries = 0;
  const alert = createAlert({ url: 'https://push.example/x', send: async () => { tries++; return { ok: false, status: 500 }; } });
  assert.equal((await alert()).outcome, 'failed'); assert.equal((await alert()).outcome, 'failed');
  assert.equal(tries, 2);
});

test('a site the owner adds is read at once, without a restart, and a half-written list changes nothing', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sites-')); const file = join(folder, 'sites.json');
  const write = (text) => writeFileSync(file, text);
  write(JSON.stringify({ sources: ['one.example'] }));
  const sources = readSources(file);
  const read = createReader({ sources, folder, visit: async () => ({ status: 200, body: 'hello' }), sleep: async () => {} });
  assert.equal((await read('https://two.example/')).outcome, 'refused');
  write(JSON.stringify({ sources: ['one.example', 'two.example'] }));
  assert.equal((await read('https://two.example/')).outcome, 'page');
  write('{"sources": ["one.ex');
  assert.deepEqual(sources(), ['one.example', 'two.example']);
});
test('anyone inside can see which sites are open', async () => {
  const server = serve({ open: [], read: async () => ({}), sources: () => ['one.example'] }).listen(0);
  await once(server, 'listening');
  const answer = await fetch(`http://127.0.0.1:${server.address().port}/sites`);
  assert.deepEqual(await answer.json(), { sites: ['one.example'] });
  server.close();
});
test('the sites named in an approved request are found, and nothing else', () => {
  const found = hostsIn({ title: 'May we read www.Plants-Example.org?', summary: 'See https://data.example.edu/a/b.html and notes.md, gate.mjs; v1.2.3, e.g. this. Mail me@mail.example.com.', recommendedAction: 'Open www.plants-example.org.' });
  assert.deepEqual(found, ['www.plants-example.org', 'data.example.edu']);
});
