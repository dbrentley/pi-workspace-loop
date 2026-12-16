import { startGoal } from './goal.mjs';
import { enableResearch, researchDenied, researchHint } from './research.mjs';
import { priorLeads } from './public-leads.mjs';
import { inheritWorkspace } from './memory.mjs';
import { start, resume, userText } from './core.mjs';
import { newDesign, designSources, referencedSources, restoreDesignReview } from './design.mjs';
import { initWorkflow, resumeWorkflow } from './workflow.mjs';
import { webMode } from './web.mjs';
import { amendGoal, restoreIntent, retireIsolatedHold } from './steering.mjs';
import { addRequirements, inferRequirements, localPath, unresolved } from './verification.mjs';
import { current, refreshEvidence } from './evidence.mjs';
import { record } from './ledger.mjs';
import { blockedRoots, rootMessage, resetAttempt } from './scheduling.mjs';
import { restoreTrackerCascade } from './tracker-repair.mjs';

// Upgrade controller-generated instructions in memory, including on status-only
// loads. Do not rewrite goals, history or checkpoint storage on inspection.
export function checkpointView(s) {
  if (!s) return s;
  if (s.reason === 'Interrupted by user.')
    s.reason = 'Interrupted: the previous turn was aborted. The cancellation source was not reported.';
  for (const field of ['reason', 'next'])
    if (/--reconciled\b/.test(s[field]))
      s[field] = 'Interrupted work needs inspection. Use /loop resume; uncertain actions remain guarded.';
  if (s.workflow?.stage === 'execute' && /^No runnable tasks:/.test(s.reason)) {
    const root = blockedRoots(s.workflow)[0];
    if (root) {
      s.next = rootMessage(root);
      s.reason = 'No runnable tasks: ' + s.next;
    }
  }
  return s;
}

export function begin(cmd, text, cwd, rev, previous) {
  let board = false,
    research = false;
  let n = null,
    m = null,
    webOnly = false;
  const sources = [];
  while (text.startsWith('--')) {
    if (cmd === 'design' && /^--research(?:\s|$)/.test(text)) {
      research = true;
      text = text.slice(10).trimStart();
      continue;
    }
    if (cmd === 'start' && /^--board(?:\s|$)/.test(text)) {
      board = true;
      text = text.slice(7).trimStart();
      continue;
    }
    const src = text.match(/^--from=(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+|$)/);
    if (src) {
      sources.push(src[1] || src[2] || src[3]);
      text = text.slice(src[0].length);
      continue;
    }
    if (/^--web-only(?:\s|$)/.test(text)) {
      if (cmd === 'design') throw Error('Use /loop design --research for public research, not --web-only.');
      webOnly = true;
      text = text.replace(/^--web-only\s*/, '');
      continue;
    }
    const a = text.match(/^--(iterations|minutes)=(\d+(?:\.\d+)?)(?:\s+|$)/);
    if (!a) throw Error('Expected --iterations=N or --minutes=M');
    text = text.slice(a[0].length);
    if (a[1] === 'iterations') n = Number(a[2]);
    else m = Number(a[2]);
  }
  if (cmd === 'design' && !text.trim()) throw Error('Usage: /loop design [--research] [--from=FILE] <idea>');
  const next = {
    ...start(text, n, m, cwd, cmd === 'design' || webOnly || webMode({ goal: text })),
    webOnly,
    rev,
  };
  if (cmd === 'design') {
    next.design = newDesign(cwd, [...sources, ...referencedSources(text)]);
    if (research) {
      enableResearch(next);
      priorLeads(next, cwd, previous);
    }
    next.next = 'Draft the specification, not the implementation.';
  } else if (board || webMode(next) || !startGoal(next, cwd, sources))
    next.workflow = initWorkflow(next, cwd, sources);
  inheritWorkspace(next, previous, cwd);
  return next;
}
// Validate revisions against a copy. A bad source or invalid flag cannot partially
// mutate the live state or silently change the operator's time/iteration budget.
export function revise(state, text, cwd, retryBlocked = false) {
  const note = userText(text, 'clarification'),
    s = structuredClone(state);
  if (s.goalLoop) {
    const original = s.workflow;
    delete s.workflow; // Amend the request, never schedule a steering ticket.
    amendGoal(s, note, cwd);
    if (s.lastIntent === 'question') s.workflow = original;
    else if (!startGoal(s, cwd, s.goalLoop.explicit))
      throw Error('Use a local brief for this workspace run.');
    retireIsolatedHold(s);
    return s;
  }
  amendGoal(s, note, cwd);
  if (s.lastIntent !== 'question') {
    const activeRefs = note
      .split(/(?<=[.!?;])\s+|\n+/)
      .filter((v) => !/(?:do not|don't|never|cancel|skip)\b/i.test(v))
      .join('\n');
    if (s.design) {
      delete s.design.readbackOnly;
      delete s.design.reviewChecks;
      if (s.design.research && researchDenied(note)) delete s.design.research;
      const required = [...s.design.sources, ...referencedSources(activeRefs)].filter(
        (file) => !s.forbiddenPaths?.includes(localPath(file, cwd)),
      );
      s.design.sources = designSources(cwd, required);
      if (s.design.stage === 'revise') s.design.stage = 'review';
    }
    resumeWorkflow(s, activeRefs, cwd, retryBlocked);
  }
  retireIsolatedHold(s);
  return s;
}
export function continueRun(state, text, cwd, history) {
  if (!state) throw Error('Nothing to resume');
  let s = checkpointView(structuredClone(state));
  const uncap = /^--until-done(?:\s|$)/.test(text);
  if (uncap) text = text.slice(12).trimStart();
  if (text.startsWith('--')) throw Error('Use /loop resume with no recovery flag.');
  if (uncap && s.phase === 'paused') {
    s.max = null;
    s.left = null;
  }
  const reason = s.reason;
  resume(s);
  restoreIntent(s);
  const active = s.workflow?.tasks.find((t) => t.state === 'doing' && t.id === s.workflow.active);
  if (active && !unresolved(s)) resetAttempt(s, active, reason);
  delete s.retry;
  delete s.contextPressure;
  delete s.healAttempts;
  delete s.recoveryFailures;
  if (!s.design && !s.requirements && !webMode(s))
    addRequirements(
      s,
      (s.effectiveClauses || [s.goal, ...(s.clarifications || [])])
        .flatMap(inferRequirements)
        .filter((v) => localPath(v.path, cwd)),
      cwd,
    );
  restoreTrackerCascade(s, cwd, history);
  restoreDesignReview(s);
  if (s.design) {
    delete s.design.reviewChecks;
    delete s.design.reviewProgress;
  }
  if (text) s = revise(s, text, cwd, true);
  else if (s.goalLoop) {
    delete s.goalLoop.last;
    delete s.goalLoop.reviewCycle;
    s.next = 'Inspect current state and continue the remaining work.';
  } else resumeWorkflow(s, '', cwd);
  retireIsolatedHold(s);
  refreshEvidence(s, cwd);
  for (const item of s.requirements || []) if (!item.versions || !current(item, cwd)) item.proof = null;
  if (s.pendingEffects?.opaque) s.interruptedOpaque = true;
  s.keepOnResume = !!(!s.design && !webMode(s) && s.pendingEffects?.paths?.length);
  if (
    s.keepOnResume &&
    s.pendingEffects.review &&
    s.pendingEffects.signatures?.['path:' + s.pendingEffects.review]
  ) {
    delete s.pendingEffects.review;
    delete s.pendingEffects.reviewCause;
  }
  s.needsInspection = unresolved(s) || s.inFlight !== false || !!s.needsInspection;
  if (!s.needsInspection)
    s.next = s.next.replace(/^Inspect the effects of the last step BEFORE retrying\. /, '');
  if (
    !text &&
    !s.needsInspection &&
    s.design?.stage === 'review' &&
    s.design.research?.reviewUrls?.length &&
    /^Design verification stalled: Fetch this cited page/.test(reason)
  )
    s.next =
      'Restart this independent review. Read both the output and named inputs. Recheck every cited page using {url} only, before calculations. Checks carry across review turns on unchanged documents.';
  if (s.needsInspection) s.reportRepair = false;
  else if (s.design?.research && !s.design.research.pages.length) s.next = researchHint(s);
  else if (
    !text &&
    s.design?.research &&
    s.design.claimed &&
    s.design.stage === 'draft' &&
    /^Design verification stalled: (?:Use the stage marker|Remove the search listing URL|Uninspected URL in ## Sources)/.test(
      reason,
    )
  ) {
    s.design.readbackOnly = true;
    s.next = `Read the saved ${s.design.file} and report DRAFT with a matching QUOTE. No new discovery needed.`;
  }
  if (
    !text &&
    !s.needsInspection &&
    s.design?.stage === 'draft' &&
    s.design.claimed &&
    s.design.readbackOnly &&
    /^Design verification stalled: Read the saved/.test(reason)
  )
    s.next = `Read all of ${s.design.file} and finish with DRAFT: a short description. Readback is matched automatically. No new discovery needed.`;
  record(s, 'resumed', { revision: s.goalVersion || 0 });
  return s;
}
