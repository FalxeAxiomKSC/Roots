// Remembers looks, proposals and what came of them, and judges from that both the changes and the skill itself.
import { check, measure, METRICS } from './checks.mjs';

export const VERSION = 1; // raise it with every change to the checks or the skill, so results can be compared
const HOUR = 3600_000;
const JUDGED = ['worked', 'partly', 'no effect', 'worse'];
export const newLedger = () => ({ looks: [], changes: [], misses: [] });

const guards = (s) => ({ finished: measure(s, 'finished'), failedRuns: measure(s, 'failedRuns'), hours: s.hours });
const better = (metric) => METRICS[metric.split('@')[0]].better;

function judge(ledger, change, s) {
  if (s.now < change.doneAt + change.checkAfterHours * HOUR) return;
  const { metric, to } = change.expect;
  const now = measure(s, metric);
  if (now === null) return;
  const up = better(metric) === 'up' ? 1 : -1;
  const moved = (now - change.before) * up;
  const others = ledger.changes.filter((c) => c !== change && c.doneAt && c.expect.metric === metric && Math.abs(c.doneAt - change.doneAt) < change.checkAfterHours * HOUR);
  change.after = now;
  change.judgedAt = s.now;
  change.result = others.length ? 'unclear' : (now - to) * up >= 0 ? 'worked' : moved > 0 ? 'partly' : moved === 0 ? 'no effect' : 'worse';
  const [was, is] = [change.guards, guards(s)];
  if (was?.hours !== is.hours) return;
  if (was.finished >= 4 && is.finished !== null && is.finished < was.finished * 0.6) change.sideEffect = `finished tasks fell from ${was.finished} to ${is.finished}`;
  else if (is.failedRuns >= was.failedRuns + 5) change.sideEffect = `failed runs rose from ${was.failedRuns} to ${is.failedRuns}`;
}

export function look(ledger, s) {
  const findings = check(s);
  const before = ledger.looks.at(-1);
  const seen = new Set(before?.findings);
  for (const change of ledger.changes) if (change.status === 'done' && !change.result) judge(ledger, change, s);
  const fresh = findings.filter((f) => !seen.has(f.id));
  // A fault that was already well under way at the last look should have been reported then.
  const slack = 24 * HOUR;
  const late = before ? fresh.filter((f) => f.since && f.since < before.at - slack) : [];
  const blind = [...s.failed.map((part) => `could not read ${part}; the checks that need it say nothing`), ...s.unknown.map((what) => `met something unknown: ${what}`)];
  ledger.last = { hours: s.hours, findings, values: Object.fromEntries(findings.map((f) => [f.metric, f.value])), snapshot: s };
  ledger.looks.push({ at: s.now, version: VERSION, findings: findings.map((f) => f.id), late: late.map((f) => f.id), blind });
  ledger.looks = ledger.looks.slice(-300);
  const any = (list) => list[Math.floor(Math.random() * list.length)];
  const day = (then) => then && s.now - then < s.hours * HOUR;
  const task = any(s.tasks.filter((t) => day(t.lastRunAt)));
  const run = any(s.runs.filter((r) => r.status === 'succeeded' && day(r.createdAt)));
  const read = [task && `task ${task.key}`, run && `run ${run.id}`].filter(Boolean);
  const calm = ledger.looks.slice(-4);
  const nextLookHours = findings.some((f) => f.level === 3) ? 6 : calm.length === 4 && calm.every((l) => !l.findings.length) ? 48 : 24;
  ledger.nextLookAt = s.now + nextLookHours * HOUR;
  return { findings, fresh, late, blind, read, nextLookHours };
}

export function propose(ledger, idea, now) {
  const finding = ledger.last?.findings.find((f) => f.id === idea.finding);
  if (!finding) throw new Error(`"${idea.finding}" is not a finding of the last look`);
  for (const field of ['change', 'why', 'undo']) if (!idea[field]?.trim()) throw new Error(`"${field}" is missing`);
  const { metric, to } = idea.expect ?? {};
  const before = METRICS[metric?.split('@')[0]] ? measure(ledger.last.snapshot, metric) : null;
  if (before === null || !Number.isFinite(to)) throw new Error(`expect needs a known metric (${Object.keys(METRICS).join(', ')}) and a number`);
  if ((to - before) * (better(metric) === 'up' ? 1 : -1) <= 0) throw new Error(`${metric} is ${before} now; ${to} would not be better`);
  if (!(idea.checkAfterHours >= 6 && idea.checkAfterHours <= 336)) throw new Error('checkAfterHours must be 6 to 336');
  for (const c of ledger.changes.filter((c) => c.finding === idea.finding)) {
    if (['open', 'accepted'].includes(c.status) || (c.status === 'done' && !c.result)) throw new Error(`${c.id} already covers this finding`);
    if (c.status === 'refused' && now - c.decidedAt < 14 * 24 * HOUR) throw new Error(`${c.id} was refused less than two weeks ago: ${c.note || c.change}`);
  }
  if (ledger.changes.filter((c) => c.status === 'open').length >= 3) throw new Error('three proposals already wait for an answer');
  const { change, why, undo, checkAfterHours } = idea;
  const entry = { id: `C${ledger.changes.length + 1}`, finding: finding.id, check: finding.check, change, why, undo, expect: { metric, to }, before, checkAfterHours, status: 'open', version: VERSION, at: now };
  ledger.changes.push(entry);
  return entry;
}

const NEXT = { accepted: ['open'], refused: ['open', 'accepted'], done: ['accepted'] };
export function decide(ledger, id, status, note, now) {
  const change = ledger.changes.find((c) => c.id === id);
  if (!change || !NEXT[status]?.includes(change.status)) throw new Error(`${id} cannot become ${status}${change ? ` from ${change.status}` : ''}`);
  Object.assign(change, { status, note: note || change.note, decidedAt: now });
  if (status === 'done') {
    const s = ledger.last.snapshot;
    Object.assign(change, { doneAt: now, before: measure(s, change.expect.metric) ?? change.before, guards: guards(s) });
  }
  return change;
}
export const miss = (ledger, what, now) => { ledger.misses.push({ what, at: now, version: VERSION }); };

// Judges the skill. Each note names a weakness and what to change; no notes means no evidence of one, not perfection.
export function health(ledger, now) {
  const lately = (at) => now - at < 30 * 24 * HOUR;
  const changes = ledger.changes.filter((c) => c.version === VERSION);
  const judged = changes.filter((c) => JUDGED.includes(c.result));
  const worked = judged.filter((c) => c.result === 'worked').length;
  const decided = changes.filter((c) => c.status !== 'open');
  const refused = decided.filter((c) => c.status === 'refused');
  const looks = ledger.looks.filter((l) => l.version === VERSION && lately(l.at));
  const notes = [];
  if (judged.length >= 5 && worked / judged.length < 0.6) notes.push(`Only ${worked} of ${judged.length} predictions came true. Look for the cause before proposing, or predict less.`);
  for (const [name, list] of Map.groupBy(refused, (c) => c.check)) {
    if (list.length >= 3 && list.length === decided.filter((c) => c.check === name).length) notes.push(`Every "${name}" proposal was refused (${list.length}). Raise its threshold, or propose something else for it.`);
  }
  const harmed = changes.filter((c) => c.sideEffect);
  if (harmed.length >= 2) notes.push(`${harmed.length} changes did harm elsewhere. Add that harm to what a proposal must weigh.`);
  for (const m of ledger.misses.filter((m) => m.version === VERSION)) notes.push(`A problem was missed: ${m.what}. Add a case for it, then a check.`);
  const late = looks.flatMap((l) => l.late);
  if (late.length >= 3) notes.push(`${late.length} problems were found over a day late (${[...new Set(late.map((id) => id.split(':')[0]))].join(', ')}). Look more often or lower the threshold.`);
  for (const line of new Set(looks.slice(-1).flatMap((l) => l.blind))) notes.push(`A blind spot: ${line}.`);
  const unclear = changes.filter((c) => c.result === 'unclear');
  if (unclear.length >= 3) notes.push(`${unclear.length} results prove nothing because changes overlapped. Make one change at a time.`);
  return { version: VERSION, looks: looks.length, judged: judged.length, worked, decided: decided.length, refused: refused.length, late: late.length, misses: ledger.misses.length, notes };
}
