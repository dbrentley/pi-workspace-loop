// Policy decides whether a call may run. This reducer only schedules another
// opportunity to work; it cannot change permissions or verify anything.
import { hash, record } from './ledger.mjs';
import { workScope } from './continuity.mjs';
import { current, invocationId } from './evidence.mjs';

// Determine ownership before considering model output or retry signals. A stale
// response must not send the *new* goal into the old provider recovery path.
export function disposition(s, turn) {
  if (turn.failure?.kind === 'aborted') return 'failure';
  if (turn.version !== (s.goalVersion || 0)) return 'superseded';
  if (turn.failure) return 'failure';
  if (
    turn.investigating ||
    s.baselineTurn ||
    (turn.inspectFirst && (s.pendingEffects?.opaque || s.pendingEffects?.paths?.length))
  )
    return 'inspection';
  return 'work';
}
export function routeAfter(previous, event) {
  const { kind, key } = event;
  if (kind === 'observation') return { last: null, flat: 0, total: previous?.total || 0 };
  const last = kind + ':' + key;
  const flat = (previous?.flat || 0) + 1,
    total = (previous?.total || 0) + 1;
  // Never mix unrelated denials into a claim of replay. Also bound an agent
  // inventing unlimited variants. Neither path awards or revokes any proof.
  const cut = previous?.last === last ? kind : flat >= 6 || total >= 12 ? 'unproductive' : null;
  return { last, flat, total, cut };
}
export function denyRoute(turn, kind, event) {
  turn.route = routeAfter(turn.route, { kind, key: hash(JSON.stringify([event.toolName, event.input])) });
  turn.cutout = turn.route.cut;
  return !!turn.cutout;
}

export function noteObservation(turn, r) {
  const observations = (turn.observations ??= new Set());
  // A new invocation ID is not progress. Distinct file ranges may be needed
  // for coverage, so count only byte-identical repeats towards a read loop.
  if (r.name === 'read' && r.versions?.[r.subject]) {
    turn.repeatedReads = turn.seen.some((v) => v.digest === r.digest) ? (turn.repeatedReads || 0) + 1 : 0;
  } else turn.repeatedReads = 0;
  const key = r.name === 'read' && r.versions?.[r.subject] ? r.digest : r.invocation;
  if (key && !observations.has(key)) {
    observations.add(key);
    turn.route = routeAfter(turn.route, { kind: 'observation' });
  }
  if (r.name === 'read' && r.subject && r.versions?.[r.subject]) {
    const reads = (turn.reads ??= new Map());
    const prev = reads.get(r.subject);
    reads.set(r.subject, {
      path: r.subject,
      version: r.versions[r.subject],
      full: !!r.fullRead || !!(prev?.full && prev.version === r.versions[r.subject]),
    });
  }
}
// Yield only the exact unchanged invocation, not the task. New ranges,
// changed artifacts, the checkpoint tool and every other route remain available.
export function repeatedRead(turn, e, cwd) {
  if (e.toolName !== 'read' || !(turn.repeatedReads >= 3)) return;
  const invocation = invocationId('read', e.input);
  return turn.seen.find((r) => r.invocation === invocation && r.versions?.[r.subject] && current(r, cwd));
}
export function noteUsage(turn, usage) {
  if (!usage) return;
  const delta = {};
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'])
    if (Number.isSafeInteger(usage[key]) && usage[key] > 0) delta[key] = usage[key];
  if (Object.keys(delta).length) {
    delta.totalTokens ??=
      (delta.input || 0) + (delta.output || 0) + (delta.cacheRead || 0) + (delta.cacheWrite || 0);
    addUsage(turn, delta);
    return delta.totalTokens;
  }
}
function addUsage(target, delta) {
  const usage = (target.usage ??= {});
  for (const [key, value] of Object.entries(delta)) usage[key] = (usage[key] || 0) + value;
}
// Commit deltas with the snapshot. A later pause or settlement has nothing
// to charge twice, including after a failed CAS or an interrupted tool.
export function flushUsage(s, turn) {
  if (!turn.usage) return;
  const task = s.workflow?.tasks.find((t) => t.id === turn.task);
  addUsage(s, turn.usage);
  if (task) addUsage(task, turn.usage);
  record(s, 'usage', { task: turn.task, ...turn.usage });
  delete turn.usage;
}
export function saveHandoff(s, turn) {
  flushUsage(s, turn);
  const task = s.workflow?.tasks.find((t) => t.id === turn.task);
  if (!task || turn.version !== (s.goalVersion || 0)) return;
  if (turn.watch && !turn.investigating && !turn.failure) {
    const keys = [...turn.watch.milestones].filter((key) => !key.startsWith('file:')).slice(-24);
    if (keys.length) task.recentMethods = { revision: turn.version, keys };
    else delete task.recentMethods;
  }
  if (!turn.reads?.size) return;
  // A map for orientation only. It cannot become a read receipt on restart.
  const files = new Map((task.inspected || []).map((v) => [v.path, v]));
  for (const [key, read] of turn.reads) {
    files.delete(key);
    files.set(key, read);
  }
  task.inspected = [...files.values()].slice(-12);
}
// Never persist tool bodies or reuse measurements across a revision, task,
// recovery or final-audit boundary. A confirmed read-only, isolated test can
// accompany the same native task through its remaining file checks.
export function handoffReceipts(s, turn) {
  if (s.phase !== 'active' || s.needsInspection || turn.version !== (s.goalVersion || 0)) return;
  if (s.design) {
    if (turn.designStage !== 'review' || s.design.stage !== 'review' || turn.inspectFirst || turn.failure)
      return;
    const receipts = turn.seen.filter(
      (r) => r.kind === 'read' && r.subject && r.versions?.[r.subject] && !r.image,
    );
    return {
      designScope: workScope(s),
      receipts: [...new Map(receipts.map((r) => [r.digest, r])).values()].slice(-24),
    };
  }
  const task = s.workflow?.tasks.find((t) => t.id === turn.task);
  const continuation =
    (s.goalLoop || (turn.native && task?.remaining)) &&
    task?.state === 'doing' &&
    s.workflow.active === turn.task;
  const review = s.goalLoop && turn.audit && s.workflow.stage === 'audit';
  if (!s.reportRepair && !continuation && !review) return;
  const receipts = turn.seen.filter(
    (r) =>
      s.reportRepair ||
      (r.kind === 'read' && r.subject && r.versions?.[r.subject]) ||
      (r.kind === 'execution' && r.isolated && r.runs?.length && r.runs.every((p) => r.versions?.[p])),
  );
  return {
    task: turn.task,
    version: turn.version,
    stage: s.workflow?.stage,
    receipts: [...new Map(receipts.map((r) => [r.digest, r])).values()]
      .sort((a, b) => Number(!!a.isolated) - Number(!!b.isolated))
      .slice(-24),
  };
}
export function reusable(r, cwd) {
  return (
    Object.keys(r.versions || {}).length > 0 && ['read', 'execution'].includes(r.kind) && current(r, cwd)
  );
}
export function retained(s, cache, cwd) {
  if (s.design || cache?.designScope) {
    if (s.needsInspection || s.design?.stage !== 'review' || cache?.designScope !== workScope(s)) return [];
    // A review is a single snapshot: never combine independent reads of
    // different generations of its input and output, even for a partial read.
    return cache.receipts.every((r) => reusable(r, cwd)) ? [...cache.receipts] : [];
  }
  if (
    !cache ||
    cache.task !== s.workflow?.active ||
    cache.stage !== s.workflow?.stage ||
    cache.version !== (s.goalVersion || 0) ||
    s.needsInspection
  )
    return [];
  return cache.receipts.filter((r) => reusable(r, cwd));
}
export function workMemory(t, cwd) {
  // Never import or recommend replaying an old shell command. Show the
  // script and separately recorded workspace data paths, not argument text.
  const previous = (t.previous?.proof || [])
    .filter((p) => p.kind === 'execution' && p.runs?.length)
    .slice(-3)
    .map((p) =>
      [...new Set([...p.runs, ...(p.arguments || [])])].filter((x) => p.versions?.[x]).slice(0, 12),
    );
  const inspected = (t.inspected || [])
    .filter((v) => current({ versions: { [v.path]: v.version } }, cwd))
    .map((v) => v.path + (v.full ? '' : ' (partial)'));
  return [
    previous.some((row) => row.length) &&
      'Prior test files and inputs (history only; check relevance, not permission or proof): ' +
        JSON.stringify(previous).slice(0, 1200),
    t.lastFinding && `Last checkpoint (history only): ${t.lastFinding}`,
    t.remaining && `Remaining: ${t.remaining}`,
    inspected.length &&
      `Already inspected, same bytes (not new proof): ${inspected.join(', ')}. Reopen only the relevant passages or required checks.`,
  ]
    .filter(Boolean)
    .join('\n');
}
