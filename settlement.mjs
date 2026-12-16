import { settleGoal } from './goal.mjs';
import { continueYield, observeWork } from './continuity.mjs';
import { finish, halt } from './core.mjs';
import { record } from './ledger.mjs';
import { finishWorkflow, redirectDetour, deferExhausted } from './workflow.mjs';
import { finishDesign } from './design.mjs';
import { webMode, webReport } from './web.mjs';
import { unresolved } from './verification.mjs';
import { finishInspection, parseReport, retryProvider, settleOperations } from './recovery.mjs';
import { disposition, reusable } from './supervisor.mjs';
import { focusText } from './progress.mjs';

function reportFor(s, turn) {
  if (turn.native) return turn.proposal;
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
export function settleTurn(s, turn, ctx) {
  const { seen, last, failure } = turn;
  const { cwd } = ctx;
  s.inFlight = false;
  const mode = disposition(s, turn);
  if (mode === 'failure') {
    s.needsInspection = unresolved(s) || turn.inspectFirst;
    if (s.pendingEffects?.opaque) s.interruptedOpaque = true;
    if (
      !s.goalLoop &&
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
  if (mode === 'superseded') {
    s.reportRepair = false;
    s.needsInspection = unresolved(s);
    if (s.pendingEffects?.opaque) s.interruptedOpaque = true;
    return;
  }
  if (mode === 'inspection') {
    finishInspection(s, last, turn.initialPaths);
    deferExhausted(s);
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
  if (s.goalLoop) {
    settleGoal(s, turn, cwd);
    return;
  }
  const before = s.actions,
    active = s.workflow?.tasks.find((t) => t.id === s.workflow.active && t.state === 'doing');
  const r = reportFor(s, turn);
  // Keep the legacy report-only route when a usable receipt exists. A
  // productive yield clears earlier detours, not evidence or the report.
  if (r && active) observeWork(s, turn, cwd);
  const yielding = !r && continueYield(s, turn, cwd);
  if (yielding === 'progress' && active) delete active.investigations;
  if (yielding === 'progress' && !s.design && !active) {
    s.next = turn.watch?.paths
      ? focusText(turn)
      : 'Continue from measured progress; finish the remaining checks.';
    return;
  }
  // Pi can still deliver a final submission after rejecting one batch member.
  // Validate it normally; a method limit only schedules a missing submission.
  if (active && turn.cutout && !r) {
    redirectDetour(
      s,
      active,
      turn.cutout,
      !turn.visual && seen.some((r) => reusable(r, cwd)),
      turn.watch && ['investigation', 'reads'].includes(turn.cutout) ? focusText(turn) : '',
    );
    return;
  }
  // A report-only turn cannot run Chrome. A visual evidence gap needs
  // the normal scoped tools, not a forced re-read of an unrelated file.
  if (active && turn.visual && !r && turn.correction && !active.visualRepair) {
    active.visualRepair = true;
    s.reportRepair = false;
    s.next = turn.correction;
    record(s, 'visual-repair', { task: active.id });
    return;
  }
  const env = {
    last,
    yielding,
    reviewStamp: turn.reviewStamp,
    cwd,
    missing: turn.missing,
    webOnly: webMode(s),
    native: !!turn.proposal,
    repairOnly: !!s.reportRepair && !!r && r.taskResult === 'working',
  };
  if (s.workflow) finishWorkflow(s, r, seen, env);
  else if (s.design) finishDesign(s, last, seen, cwd, yielding, turn.reviewStamp);
  else finish(s, r, seen, env);
  if (webMode(s) && !r && !['intake', 'plan'].includes(s.workflow?.stage))
    s.next =
      'Read an online source using the browser. Cite the exact URL and quote from its snapshot. Do not search local files.';
  const invalid = before === s.actions && s.stalls > 0;
  if (invalid && !r && turn.native)
    s.next =
      turn.correction ||
      'Submit loop_checkpoint alone, using current measurements. Do not repeat finished work.';
  if (before !== s.actions && s.stalls === 0) {
    delete s.recoveryFailures;
    delete s.lastFailedTask;
    if (active) delete active.visualRepair;
  }
  s.reportRepair = !!(
    invalid &&
    !turn.visual &&
    !s.reportRepair &&
    !s.design &&
    !webMode(s) &&
    (!s.workflow || s.workflow.stage === 'execute') &&
    (!r || /checks\[|no successful inspection/.test(s.next)) &&
    (seen.some((r) => reusable(r, cwd)) || turn.possiblyChanged)
  );
  if (active?.state === 'verified') {
    delete s.healKey;
    delete s.healAttempts;
    return active;
  }
  if (s.phase === 'active' && s.workflow?.stage === 'execute' && !s.workflow.tasks.length)
    halt(s, 'paused', 'No work remains on the effective board. Specify the remaining outcome.');
}
