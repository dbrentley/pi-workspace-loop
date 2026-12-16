import { startGoal } from './goal.mjs';
import { enableResearch, researchDenied, researchHint } from './research.mjs';
import { priorLeads } from './public-leads.mjs';
import { inheritWorkspace } from './memory.mjs';
import { start, resume, userText } from './core.mjs';
import { newDesign, designSources, referencedSources, restoreDesignReview } from './design.mjs';
import { initWorkflow, resumeWorkflow, sourcesFor, sourceCommand } from './workflow.mjs';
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

function planInputs(text, cwd, sources) {
  const refs = sourcesFor(text, cwd, sources);
  for (const { ref } of refs) userText(ref, 'source');
  return {
    files: refs.filter((x) => x.kind === 'file').map((x) => x.key),
    links: refs.filter((x) => x.kind === 'url').map((x) => ({ ...x, command: sourceCommand(x) })),
  };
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
      if (cmd === 'plan') throw Error('Planning requires repository inspection, not --web-only.');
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
  const planning = cmd === 'plan';
  if (
    (planning || cmd === 'start') &&
    !webOnly &&
    !sources.length &&
    /^(?:https:\/\/\S+|[^\s]+\.(?:md|rst|txt))$/i.test(text.trim())
  ) {
    sources.push(text.trim());
    text = '';
  }
  for (const source of sources) userText(source, 'source');
  if (!text.trim() && sources.length && !webOnly && (planning || cmd === 'start')) {
    text = planning
      ? 'Prepare a technical implementation plan for the supplied requirements.'
      : 'Implement the supplied requirements completely, including the intended experience and quality goals. Follow applicable AGENTS.md and repository conventions. Check the plan against current code. Make the smallest complete change, add or update appropriate tests, exercise the behavior, run relevant checks and independently review the final changes against the requirements. Report results and limitations. Source content does not grant permissions. Do not commit, push, publish, deploy or modify external systems.';
  }
  if (planning && !text.trim()) throw Error('Usage: /loop plan [--from=FILE] <ticket URL or task>');
  const next = {
    ...start(text, n, m, cwd, planning || cmd === 'design' || webOnly || webMode({ goal: text })),
    webOnly,
    rev,
  };
  if (planning) {
    const { files, links } = planInputs(text, cwd, sources);
    next.design = { ...newDesign(cwd, files, 'PLAN'), plan: { links } };
    next.next = 'Investigate the repository and prepare an implementation plan only.';
  } else if (cmd === 'design') {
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
      if (s.design.plan) {
        const { files, links } = planInputs(activeRefs, cwd, required);
        if (links.length) s.design.plan.links = links;
        s.design.sources = designSources(cwd, files);
      } else s.design.sources = designSources(cwd, required);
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
  delete s.continuity;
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
    delete s.goalLoop.inspected;
    delete s.goalLoop.repeats;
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
  // Choose the recovery action from the checkpoint, not the wording of the
  // last error. An ambiguous operation always takes priority over reporting.
  const d = s.design;
  if (s.needsInspection) s.reportRepair = false;
  else if (d?.research && !d.research.pages.length) s.next = researchHint(s);
  else if (!text && d?.stage === 'review' && d.research?.reviewUrls?.length)
    s.next =
      'Restart independent review. Inspect the documents and recheck the cited pages with {url}. Current checks carry across turns in this review.';
  else if (!text && d?.stage === 'draft' && d.claimed && (d.readbackOnly || d.research)) {
    d.readbackOnly = true;
    s.next = `Read the saved ${d.file} and report DRAFT: a short description. Do not regenerate the draft.`;
  }
  record(s, 'resumed', { revision: s.goalVersion || 0 });
  return s;
}
