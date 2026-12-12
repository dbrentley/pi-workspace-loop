import { hash, record } from './ledger.mjs';
import { classifyCitations, current, version } from './evidence.mjs';
import { localPath } from './execution.mjs';
import { trackingSource } from './scope.mjs';

// An older controller reopened the entire dependent chain on *intent*, even
// for a progress-log edit. Only undo a demonstrably spurious invalidation.
// An unversioned historical result or a missing event is not recoverable here.
export function restoreTrackerCascade(s, cwd, history) {
  const f = s.workflow;
  if (!history?.length || f?.stage !== 'execute' || s.pendingEffects || s.design) return;
  const at = history.findLastIndex((e) => e.kind === 'reopened');
  const intent = history[at - 1],
    roots = history[at]?.data.tasks;
  if (
    !roots?.length ||
    intent?.kind !== 'intent' ||
    !['write', 'edit'].includes(intent.data.tool) ||
    !intent.data.id
  )
    return;
  const after = history.slice(at + 1);
  if (
    after.some((e) => ['board', 'goal', 'source-change', 'tracker-restored', 'route'].includes(e.kind)) ||
    !after.some((e) => e.kind === 'result' && e.data.id === intent.data.id && e.data.result === 'returned')
  )
    return;
  const file = f.sources
    .filter((src) => trackingSource(s, src))
    .map((src) => localPath(src.key, cwd))
    .find((p) => p && hash(p) === intent.data.target);
  if (!file || !version(file, cwd)) return;
  const eligible = new Set(roots);
  for (const id of eligible) for (const t of f.tasks) if (t.dependsOn.includes(id)) eligible.add(t.id);
  const recovered = new Map();
  for (const t of f.tasks) {
    if (
      !eligible.has(t.id) ||
      !['doing', 'todo'].includes(t.state) ||
      t.proof?.length ||
      !t.previous?.proof?.length ||
      t.revision !== (s.goalVersion || 0) ||
      t.recheck ||
      t.remaining ||
      !t.verifiedCriteria?.length
    )
      continue;
    const verifiedAt = history
      .slice(0, at)
      .findLastIndex((e) => e.kind === 'verified' && e.data.task === t.id);
    const last = history[verifiedAt];
    // Never infer that a historical card was current before this edit if
    // there was another invalidation or a manual board/goal change in between.
    if (
      !last ||
      history
        .slice(verifiedAt + 1, at)
        .some((e) => ['board', 'goal', 'reopened', 'source-change', 'route'].includes(e.kind))
    )
      continue;
    const proof = structuredClone(t.previous.proof);
    if (
      after.some(
        (e) => e.data.task === t.id && ['intent', 'report', 'verified', 'deferred'].includes(e.kind),
      ) ||
      proof.some((p) => p.criterion !== t.id || !p.versions) ||
      JSON.stringify(last.data.proof) !== JSON.stringify(proof.map((p) => p.id)) ||
      JSON.stringify(last.data.versions) !==
        JSON.stringify(proof.flatMap((p) => Object.values(p.versions))) ||
      t.verifiedCriteria.some(
        (c) => !c.receipts?.length || c.receipts.some((id) => !proof.some((p) => p.id === id)),
      ) ||
      !proof.some((p) => p.kind === 'execution' && p.runs?.length && p.runs.every((x) => p.versions[x]))
    )
      continue;
    const candidate = { ...t, proof, state: 'verified', summary: t.previous.summary };
    classifyCitations(s, candidate, cwd, { legacy: true });
    if (
      roots.includes(t.id) &&
      !proof.some((p) => p.path === file && p.citation && p.citation === intent.data.preimage)
    )
      continue;
    // Only this tracker may be detached during restoration, never a second
    // changed input that happened to have a documentation extension too.
    const onlyTracker = t.previous.proof.every((p) =>
      current(
        { versions: Object.fromEntries(Object.entries(p.versions).filter(([key]) => key !== file)) },
        cwd,
      ),
    );
    if (onlyTracker && proof.every((p) => current(p, cwd))) recovered.set(t.id, candidate);
  }
  // Parents first. Never promote a dependent through a missing or dirty input.
  const restored = [];
  let changed;
  do {
    changed = false;
    for (const t of f.tasks) {
      if (
        !recovered.has(t.id) ||
        !t.dependsOn.every((id) => f.tasks.some((v) => v.id === id && v.state === 'verified'))
      )
        continue;
      Object.assign(t, recovered.get(t.id));
      if (f.active === t.id) f.active = null;
      restored.push(t.id);
      recovered.delete(t.id);
      changed = true;
    }
  } while (changed);
  if (restored.length) {
    record(s, 'tracker-restored', { tasks: restored, target: hash(file) });
    if (f.tasks.every((t) => t.state === 'verified')) f.stage = 'audit';
    s.next = 'Review changed progress citations at final audit. Continue unmet work only.';
  }
}
