// The updater's own decisions, with a stand-in for Docker: what it installs, refuses, undoes and never touches.
// It needs PowerShell: `pwsh` on the path, or its place in PWSH.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const PWSH = process.env.PWSH || 'pwsh';
const skip = spawnSync(PWSH, ['-NoProfile', '-Command', 'exit 0'], { env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' } }).status === 0 ? false : 'no PowerShell here';
const TOOLS = fileURLToPath(new URL('../../', import.meta.url));
const PARTS = ['plan-gate', 'way-out', 'company-review', 'install'];

// A company as it runs now, with things only its owner has; and a new version, changed as the test asks.
function setup(change = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'update-')); const kit = join(dir, 'kit'); const at = (name) => join(kit, name);
  mkdirSync(at('rules/paperclip'), { recursive: true });
  for (const part of PARTS) cpSync(join(TOOLS, 'paperclip', part), at(`rules/paperclip/${part}`), { recursive: true });
  cpSync(join(TOOLS, 'usage-guard'), at('rules/usage-guard'), { recursive: true });
  cpSync(join(TOOLS, 'paperclip/install/compose.yml'), at('compose.yml'));
  writeFileSync(at('.env'), 'AUTH_SECRET=a\nAGENT_SECRET=b\n');
  writeFileSync(at('sites.json'), '{"open":[],"sources":["*"],"blocked":["closed.example"]}\n');
  writeFileSync(at('rules/HANDBOOK.md'), 'the owner\'s handbook\n');
  writeFileSync(at('rules/plan-shares.json'), '{"total":90,"shares":{"roots":{"week":60,"fiveHour":50}}}\n');
  const next = join(dir, 'Roots-x/tools');
  for (const part of PARTS) cpSync(join(TOOLS, 'paperclip', part), join(next, 'paperclip', part), { recursive: true });
  cpSync(join(TOOLS, 'usage-guard'), join(next, 'usage-guard'), { recursive: true });
  appendFileSync(join(next, 'paperclip/plan-gate/pace.mjs'), '// new\n');
  change((name, text) => appendFileSync(join(next, name), text));
  execFileSync('python3', ['-m', 'zipfile', '-c', join(dir, 'new.zip'), 'Roots-x'], { cwd: dir });
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin/docker'), `#!/bin/sh
echo "$*" >> '${dir}/calls'
case "$*" in
  *"node --test"*) if grep -q FAILS '${kit}/rules/next/paperclip/plan-gate/gate.mjs'; then echo 'not ok'; exit 1; fi ;;
  *"ps --status"*) echo abc ;;
  *8118/sites*) if grep -q BROKEN '${kit}/rules/paperclip/way-out/way-out.mjs'; then exit 7; fi; echo '{"sites":["*"],"blocked":[]}' ;;
  *ROOTS_CLAUDE=env*) echo 0 ;;
esac
`, { mode: 0o755 });
  const files = () => Object.fromEntries(readdirSync(kit, { recursive: true }).filter((name) => !name.startsWith('update/') && statSync(at(name)).isFile()).map((name) => [relative('.', name), readFileSync(at(name), 'utf8')]));
  const run = async (...more) => {
    const page = createServer((_, answer) => answer.end('ok')).listen(0); await once(page, 'listening');
    const child = spawn(PWSH, ['-NoProfile', '-File', join(TOOLS, 'paperclip/install/update.ps1'), '-Kit', kit, '-Zip', join(dir, 'new.zip'), '-Page', `http://127.0.0.1:${page.address().port}`, ...more],
      { env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1', POWERSHELL_TELEMETRY_OPTOUT: '1', NO_COLOR: '1', no_proxy: '127.0.0.1', NO_PROXY: '127.0.0.1' } });
    let said = ''; for (const stream of [child.stdout, child.stderr]) stream.on('data', (text) => { said += text; });
    const [code] = await once(child, 'close'); page.close();
    return { code, said };
  };
  const calls = () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8') : '');
  return { run, files, at, calls };
}
const OWN = ['.env', 'sites.json', 'rules/HANDBOOK.md', 'rules/plan-shares.json'];

test('a good version goes in once, and what is the owner\'s stays as it is', { skip }, async () => {
  const t = setup(); rmSync(t.at('rules/paperclip/plan-gate/limits.mjs')); const before = t.files();
  const { code, said } = await t.run();
  assert.equal(code, 0, said);
  const after = t.files();
  assert.match(after['rules/paperclip/plan-gate/pace.mjs'], /\/\/ new/);
  assert.ok(after['rules/paperclip/plan-gate/limits.mjs']);
  for (const name of OWN) assert.equal(after[name], before[name], name);
  assert.equal(existsSync(t.at('rules/next')), false);
  assert.doesNotMatch(t.calls(), /restart|down|build/);
  assert.match((await t.run()).said, /Nothing new/);
});
test('a version that fails its tests changes nothing', { skip }, async () => {
  const t = setup((add) => add('paperclip/plan-gate/gate.mjs', '// FAILS\n')); const before = t.files();
  const { code, said } = await t.run();
  assert.notEqual(code, 0); assert.match(said, /did not pass its tests/);
  assert.deepEqual(t.files(), before);
  assert.doesNotMatch(t.calls(), /up -d|restart/);
});
test('a version that breaks the company is undone', { skip }, async () => {
  const t = setup((add) => { add('paperclip/way-out/way-out.mjs', '// BROKEN\n'); add('paperclip/install/compose.yml', '# other\n'); add('paperclip/plan-gate/only-new.mjs', '// new\n'); });
  mkdirSync(t.at('.claude/skills/company-review'), { recursive: true }); writeFileSync(t.at('.claude/skills/company-review/SKILL.md'), 'the old skill\n');
  const before = t.files();
  const { code, said } = await t.run();
  assert.notEqual(code, 0); assert.match(said.replace(/\s+/g, ' '), /old version is back and running/, said);
  assert.deepEqual(t.files(), before);
  assert.equal(t.calls().match(/restart way-out/g).length, 2);
});
test('a review skill improved here stays, until -Review asks for the new one', { skip }, async () => {
  const t = setup(); const name = 'rules/paperclip/company-review/checks.mjs';
  appendFileSync(t.at(name), '// mine\n');
  assert.match((await t.run()).said, /improvements to the review skill were kept/);
  assert.match(t.files()[name], /\/\/ mine/);
  assert.equal((await t.run('-Force', '-Review')).code, 0);
  assert.doesNotMatch(t.files()[name], /\/\/ mine/);
});
