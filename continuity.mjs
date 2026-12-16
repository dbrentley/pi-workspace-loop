// Scheduling only. Nothing here can satisfy a requirement, authorize a
// tool, restore a side effect, or turn a failed check into a successful one.
import { hash, record } from './ledger.mjs';
import { current, readCoverage } from './evidence.mjs';

export function workScope(s) {
  const d = s.design,
    f = s.workflow;
  return hash(
    JSON.stringify([s.id, s.goalVersion || 0, f?.stage, f?.active, d?.stage, d?.file, d?.revisions?.at(-1)]),
  );
}
function memory(s) {
  const scope = workScope(s);
  if (s.continuity?.scope !== scope) s.continuity = { scope, seen: [], ranges: {}, computations: [] };
  return s.continuity;
}
// Observe actual coverage, not the requested offset, invocation, receipt ID,
// wall time or result ordering. Overlapping and alternating reads converge.
function extend(prior, start, end) {
  if (prior.some(([a, b]) => a <= start && b >= end)) return false;
  if (prior.length >= 64) return false;
  for (let i = prior.length - 1; i >= 0; i--) {
    const [a, b] = prior[i];
    if (a > end + 1 || b < start - 1) continue;
    start = Math.min(start, a);
    end = Math.max(end, b);
    prior.splice(i, 1);
  }
  prior.push([start, end]);
  return true;
}
export function observeWork(s, turn, cwd) {
  const m = memory(s),
    kinds = new Set(),
    files = new Map();
  function mark(kind, data) {
    const key = hash(JSON.stringify([kind, data])).slice(0, 32);
    if (m.seen.includes(key)) return;
    if (m.seen.length >= 256) m.seen.shift();
    m.seen.push(key);
    kinds.add(kind);
  }
  for (const r of turn.seen || []) {
    if (r.kind === 'read' && r.subject && r.versions?.[r.subject]) {
      if (!files.has(r.subject)) files.set(r.subject, []);
      files.get(r.subject).push(r);
    }
    if (r.kind === 'execution' && current(r, cwd))
      mark('test', [r.runs || [], Object.entries(r.versions || {}).sort()]);
  }
  for (const [file, reads] of files) {
    try {
      const first = reads.find((r) => current(r, cwd));
      if (!first) continue;
      const id = hash(file + '\0' + first.versions[file]).slice(0, 32);
      const keys = Object.keys(m.ranges);
      if (!m.ranges[id] && keys.length >= 128) delete m.ranges[keys[0]];
      const ranges = (m.ranges[id] ??= []);
      if (ranges[0]?.[1] === Number.MAX_SAFE_INTEGER) continue;
      const coverage = readCoverage(reads, file, cwd, (a, b) => {
        if (extend(ranges, a, b)) kinds.add('read');
      });
      if (coverage.complete && !ranges.some(([a, b]) => a === 1 && b === Number.MAX_SAFE_INTEGER)) {
        m.ranges[id] = [[1, Number.MAX_SAFE_INTEGER]];
        kinds.add('read');
      }
    } catch {
      /* Missing or changing documents cannot buy a retry. */
    }
  }
  for (const key of turn.changedVersions || []) mark('change', key);
  for (const key of turn.viewChanges || []) mark('interaction', key);
  if (s.design) {
    for (const p of s.design.research?.pages || [])
      if (p.iteration === s.i && p.digest) mark('source', p.url);
    for (const key of turn.calculations || []) {
      const digest = hash(key).slice(0, 32);
      if (m.computations.length >= 32 || m.computations.includes(digest)) continue;
      m.computations.push(digest);
      kinds.add('calculation');
    }
  }
  return [...kinds];
}
export function continueYield(s, turn, cwd) {
  if (
    !['reads', 'investigation'].includes(turn.cutout) ||
    turn.last?.trim() ||
    turn.proposal ||
    s.reportRepair
  )
    return;
  const kinds = observeWork(s, turn, cwd);
  record(s, 'work-yield', { stage: s.design?.stage || s.workflow?.stage, kinds });
  if (!kinds.length) return 'repeat';
  s.stalls = 0;
  return 'progress';
}
