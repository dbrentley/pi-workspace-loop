import { finish, halt } from './core.mjs';
import { finishWorkflow, redirectDetour } from './workflow.mjs';
import { finishDesign } from './design.mjs';
import { webMode, webReport } from './web.mjs';
import { unresolved } from './verification.mjs';
import { finishInspection, parseReport, retryProvider, settleOperations } from './recovery.mjs';
import { current } from './evidence.mjs';

function reportFor(s, turn) {
  if (webMode(s)) {
    const answer = webReport(turn.last, turn.seen, turn.accessError);
    if (answer) return answer;
  }
  let report;
  try {
    report = parseReport(turn.last);
  } catch {
    return;
  }
  if (
    !webMode(s) ||
    ['intake', 'plan'].includes(s.workflow?.stage) ||
    (s.workflow && (report?.addTasks || report?.reopen || report?.waitFor))
  )
    return report;
}
export function repairable(receipts, cwd) {
  // Do not persist bodies. Unversioned network state and guesses cannot be reused.
  return receipts
    .filter(
      (r) =>
        Object.keys(r.versions || {}).length && ['read', 'execution'].includes(r.kind) && current(r, cwd),
    )
    .slice(-24);
}
export function settleTurn(s, turn, ctx) {
  const { seen, last, failure } = turn;
  const { cwd } = ctx;
  s.inFlight = false;
  if (failure) {
    s.needsInspection = unresolved(s) || turn.inspectFirst;
    if (s.pendingEffects?.opaque) s.interruptedOpaque = true;
    if (
      failure.kind === 'truncation' &&
      !s.needsInspection &&
      !s.design &&
      (!s.workflow || s.workflow.stage === 'execute')
    )
      s.reportRepair = true;
    retryProvider(s, failure);
    return;
  }
  delete s.retry;
  if (turn.version !== (s.goalVersion || 0)) {
    s.reportRepair = false;
    s.needsInspection = unresolved(s);
    if (s.pendingEffects?.opaque) s.interruptedOpaque = true;
    return;
  }
  if (turn.investigating || s.baselineTurn || (turn.inspectFirst && unresolved(s))) {
    finishInspection(s, last, turn.initialPaths);
    return;
  }
  settleOperations(s);
  s.needsInspection = unresolved(s);
  if (s.needsInspection) {
    s.reportRepair = false;
    s.next = 'Inspect the outstanding operation before continuing. No completion credit.';
    return;
  }
  s.keepOnResume = false;
  if (turn.task && turn.task !== s.workflow?.active) {
    // A prerequisite changed mid-dispatch. Its work was journaled, but a stale
    // acceptance report cannot advance the new board or count as a stall.
    s.reportRepair = false;
    return;
  }
  const before = s.actions,
    active = s.workflow?.tasks.find((t) => t.id === s.workflow.active && t.state === 'doing');
  if (active && turn.cutout) {
    redirectDetour(s, active, turn.cutout);
    return;
  }
  const r = reportFor(s, turn),
    env = { last, cwd, missing: turn.missing, webOnly: webMode(s) };
  if (s.workflow) finishWorkflow(s, r, seen, env);
  else if (s.design) finishDesign(s, last, seen, cwd);
  else finish(s, r, seen, env);
  if (webMode(s) && !r && !['intake', 'plan'].includes(s.workflow?.stage))
    s.next =
      'Read an online source using the browser. Cite the exact URL and quote from its snapshot. Do not search local files.';
  const invalid = before === s.actions && s.stalls > 0;
  if (before !== s.actions && s.stalls === 0) {
    delete s.recoveryFailures;
    delete s.lastFailedTask;
  }
  s.reportRepair = !!(
    invalid &&
    !s.reportRepair &&
    !s.design &&
    !webMode(s) &&
    (!s.workflow || s.workflow.stage === 'execute') &&
    (!r || /checks\[|no successful inspection/.test(s.next)) &&
    (repairable(seen, cwd).length || turn.possiblyChanged)
  );
  if (active?.state === 'verified') {
    delete s.healKey;
    delete s.healAttempts;
    return active;
  }
  if (s.phase === 'active' && s.workflow?.stage === 'execute' && !s.workflow.tasks.length)
    halt(s, 'paused', 'No work remains on the effective board. Specify the remaining outcome.');
}
