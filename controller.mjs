import {
  coreVersion,
  store,
  reserve,
  remaining,
  halt,
  status,
  pauseNotice,
  receipt,
  clean,
} from './core.mjs';
import {
  journal,
  localPath,
  missingRead,
  checkResult,
  opaqueResult,
  reconcileRead,
  rejectedDesignEdit,
  unresolved,
} from './verification.mjs';
import { browser, webMode, recordPage } from './web.mjs';
import {
  boardStatus,
  scheduleTask,
  selectTask,
  markSource,
  refreshSources,
  deferExhausted,
} from './workflow.mjs';
import { randomUUID } from 'node:crypto';
import {
  browserCall,
  trackLocalPage,
  shotTargets,
  savedShot,
  captureTool,
  captureName,
} from './local-checks.mjs';
import { projectLoopContext, contextBudget } from './context.mjs';
import { offlineTask } from './scope.mjs';
import { steerKind } from './steering.mjs';
import { resultsText, taskCard, nextLabel, goalCard, usageLine, activityLine } from './results.mjs';
import {
  watchWork,
  startBatch,
  response,
  observeResult,
  finishBatch,
  guidance,
  repeatedMethod,
} from './progress.mjs';
import {
  failureOf,
  operationGuard,
  priorPageErrors,
  replayReason,
  prepareRecovery,
  recoverable,
  bindLegacyGuards,
  codeObservation,
} from './recovery.mjs';
import { restoreLeads } from './public-leads.mjs';
import { planningScope } from './planning.mjs';
import { reviewStamp } from './design.mjs';
import { begin, checkpointView, continueRun, revise } from './commands.mjs';
import { iterationPrompt } from './prompts.mjs';
import { policy } from './policy.mjs';
import { rememberView, acceptedViews, reviewTargets } from './review.mjs';
import { settleTurn } from './settlement.mjs';
import { refreshEvidence, version, invocationId, current, criteriaFor } from './evidence.mjs';
import { probeCall, probeRestricted, visualChecks, pixelTool, pixelName } from './visual.mjs';
import { invocation } from './execution.mjs';
import { record, hash } from './ledger.mjs';
import { cleanupName, cleanupRequested, cleanupTool, rememberScratch } from './scratch.mjs';
import { workspaceOutput } from './boundary.mjs';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkpointName, checkpointTool } from './checkpoint.mjs';
import { clickRoute, exhausted, changeTarget, noteClick, observeUI, actionOnPage } from './ui-routes.mjs';
import { profileReading, statusRoutes } from './workload.mjs';
import { rememberImage } from './visual-bank.mjs';
import {
  denyRoute,
  routeAfter,
  noteObservation,
  noteUsage,
  flushUsage,
  saveHandoff,
  handoffReceipts,
  retained,
  repeatedRead,
  reusable,
} from './supervisor.mjs';
export { parseReport } from './recovery.mjs';
// Keep independent labels: Pi reloads can retain an older imported validator.
import { tabName, tabTool, tabLimit } from './tabs.mjs';
import { prepareGoal, missingSources, rememberSource } from './goal.mjs';
import {
  researchTool,
  researchHint,
  collectResearch,
  annotated,
  searchName,
  fetchName,
} from './research.mjs';
import { calcName, calcTool } from './calculation.mjs';
import { investigationHint } from './investigation.mjs';
const controllerVersion = '4.6.0';

export function registerLoop(pi, openStore = store) {
  let db,
    s,
    ctx,
    timer,
    deadline,
    expected = '',
    owned = false,
    inRun = false,
    unsaved = false,
    draining = false,
    epoch = 0;
  let turn, cache, diagnostic, priorWork;
  const tabs = new Map(),
    unmanaged = new Set();
  const pages = new Map(),
    localPages = new Map(),
    interactions = new Set();
  pi.registerTool?.(calcTool(() => ({ s, turn })));
  pi.registerTool?.(cleanupTool(() => ({ s, turn }), persist));
  pi.registerTool?.(tabTool(() => ({ s, turn })));
  pi.registerTool?.(captureTool(() => ({ s, turn })));
  pi.registerTool?.(pixelTool(() => ({ s, turn })));
  pi.registerTool?.(checkpointTool(() => ({ s, turn, ctx })));
  const addedTools = new Set();
  function visualAccess(name, enable) {
    if (!pi.getActiveTools || !pi.setActiveTools) return false;
    const names = pi.getActiveTools();
    if (!enable) {
      if (addedTools.delete(name) && names.includes(name)) pi.setActiveTools(names.filter((n) => n !== name));
      return false;
    }
    if (names.includes(name)) return true;
    if (!pi.getAllTools().some((t) => t.name === name)) return false;
    pi.setActiveTools([...names, name]);
    if (pi.getActiveTools().includes(name)) addedTools.add(name);
    return addedTools.has(name);
  }
  // Activate only our own reporting tool. Pi still enforces its tool allowlist.
  let activated = false;
  function reporting(enabled) {
    if (!pi.registerTool || !pi.getActiveTools || !pi.setActiveTools) return false;
    const names = pi.getActiveTools();
    if (!enabled) {
      if (activated && names.includes(checkpointName))
        pi.setActiveTools(names.filter((n) => n !== checkpointName));
      activated = false;
      return false;
    }
    if (names.includes(checkpointName)) return true;
    if (!pi.getAllTools().some((t) => t.name === checkpointName)) return false;
    pi.setActiveTools([...names, checkpointName]);
    activated = pi.getActiveTools().includes(checkpointName);
    return activated;
  }
  const notify = (text, level = 'info') => ctx.ui.notify(text, level);
  function show(full = false) {
    const detail = () =>
      [
        status(s),
        activityLine(s),
        s?.goalLoop ? 'Mode: direct goal / ' + s.workflow.stage : s?.workflow && boardStatus(s.workflow),
        s?.usage && 'Run: ' + usageLine(s.usage),
      ]
        .filter(Boolean)
        .join('\n');
    let message;
    if (s?.phase === 'complete')
      message =
        goalCard(s, ctx.cwd) +
        (s.goalLoop
          ? '\nFull handoff, links and receipts: /loop results'
          : '\nTask summaries and evidence: /loop results') +
        (full ? '\n\n' + detail() : '');
    else if (s?.phase === 'paused') {
      const canRecover =
        /^Read-only recovery:|^Interrupted action has unknown effects/.test(s.reason) &&
        recoverable(s, ctx) &&
        (s.max == null || s.i < s.max) &&
        (s.left == null || s.left > 0);
      message =
        (canRecover
          ? 'paused: Pi can recover this verification failure automatically.\nRun: /loop resume'
          : pauseNotice(s)) +
        '\nVerified results: /loop results' +
        (full
          ? '\n\n--- Debug details ---\n' + detail()
          : s.goalLoop
            ? '\nFull goal and evidence: /loop status'
            : '\nFull goal, task board and receipts: /loop status');
    } else message = detail();
    notify(
      message + `\nWorkspace: ${ctx.cwd}\nController: ${controllerVersion}; validator: ${coreVersion}`,
      s?.phase === 'paused' ? 'warning' : 'info',
    );
  }
  function cancel() {
    clearTimeout(timer);
    clearTimeout(deadline);
    expected = '';
    inRun = false;
    owned = false;
    turn = null;
    cache = undefined;
    diagnostic = undefined;
    priorWork = undefined;
    localPages.clear();
    if (tabs.size)
      notify(
        `Loop ended with ${tabs.size} browser tab(s) not confirmed closed. Check Chrome manually.`,
        'warning',
      );
    tabs.clear();
    unmanaged.clear();
    visualAccess(tabName, false);
    visualAccess(cleanupName, false);
    visualAccess(calcName, false);
    visualAccess(pixelName, false);
    visualAccess(captureName, false);
    reporting(false);
  }
  function interrupt() {
    if (inRun || expected) {
      draining = true;
      ctx.abort();
    }
  }
  function persist() {
    try {
      db.put(s);
      unsaved = false;
      return true;
    } catch (error) {
      interrupt();
      cancel();
      if (s.phase === 'active') halt(s, 'paused', 'Storage failure; inspect partial effects.');
      unsaved = true;
      notify(
        `paused: Checkpoint NOT saved.\nDo now: fix the storage error before restarting Pi. Then run /loop status and inspect partial changes before resuming.\nStorage error: ${String(error)}`,
        'error',
      );
      return false;
    }
  }
  function end(phase, why, abort = false) {
    if (turn) saveHandoff(s, turn);
    if (abort) interrupt();
    cancel();
    delete s.retry;
    halt(s, phase, why);
    if (persist()) show();
  }
  function finishDispatch(verified) {
    if (!persist()) return;
    if (verified)
      notify(taskCard(verified, ctx.cwd) + '\nNext: ' + nextLabel(s) + '\nAll results: /loop results');
    if (s.phase === 'active') schedule();
    else {
      cancel();
      if (s.phase === 'complete' && (s.goalLoop || s.design?.stage === 'ready') && pi.sendMessage) {
        // A notification isn't part of the conversation. Append the handoff
        // only after successful settlement, without dispatching another turn.
        try {
          pi.sendMessage(
            {
              customType: 'loop-result',
              content:
                (s.goalLoop
                  ? goalCard(s, ctx.cwd, true, false)
                  : [s.next, s.reason, usageLine(s.usage)].filter(Boolean).join('\n\n')) +
                '\n\nEvidence details: /loop results',
              display: true,
            },
            { triggerTurn: false },
          );
          return notify('complete: Handoff saved in chat. Evidence details: /loop results');
        } catch {
          // Fall back to the ordinary completion card if the session closed.
        }
      }
      show();
    }
  }
  function schedule() {
    clearTimeout(timer);
    if (!owned || expected || inRun) return;
    const delay = Math.max(300, (s.retry?.at || 0) - Date.now());
    timer = setTimeout(dispatch, Math.min(delay, 2147483647));
  }
  function dispatch() {
    if (!owned || expected || inRun) return;
    if (s.retry?.at > Date.now()) return schedule();
    if (!ctx.isIdle() || ctx.hasPendingMessages()) return end('paused', 'Other Pi work is pending.');
    if (!reserve(s)) return finishDispatch();
    try {
      refreshSources(s, ctx.cwd);
      refreshEvidence(s, ctx.cwd);
      if (s.needsInspection && s.pendingEffects?.opaque && !webMode(s)) {
        prepareRecovery(s, ctx, diagnostic);
        deferExhausted(s);
      }
      diagnostic = undefined;
      if (s.phase !== 'active') return finishDispatch();
      const inspectFirst = !!s.needsInspection || unresolved(s);
      if (inspectFirst) s.keepOnResume = !!(!s.design && !webMode(s) && s.pendingEffects?.paths?.length);
      if (s.goalLoop) prepareGoal(s, ctx.cwd);
      else if (s.workflow) {
        if (inspectFirst) selectTask(s.workflow);
        else scheduleTask(s);
      }
      if (s.phase !== 'active') return finishDispatch();
      turn = {
        designStage: s.design?.stage,
        reviewStamp: !inspectFirst ? reviewStamp(s, ctx.cwd) : undefined,
        task: s.workflow?.active,
        offline: offlineTask(s),
        native: reporting(
          !s.goalLoop &&
            !!s.workflow &&
            !s.design &&
            !webMode(s) &&
            !s.pendingEffects?.opaque &&
            !s.baselineTurn &&
            !s.keepOnResume,
        ),
        version: s.goalVersion || 0,
        inspectFirst,
        initialPaths: s.pendingEffects?.paths?.length || 0,
        investigating: !!(inspectFirst && s.pendingEffects?.opaque && !s.design && !webMode(s)),
        seen: inspectFirst ? [] : retained(s, cache, ctx.cwd),
        missing: new Set(),
        wrappers: new Map(),
        batchCalls: 0,
        batchMayMutate: false,
        pages,
        localPages,
        last: '',
        failure: null,
      };
      if (s.design?.reviewChecks && s.design.reviewChecks.stamp !== turn.reviewStamp)
        delete s.design.reviewChecks;
      if (s.goalLoop && s.workflow.stage === 'audit' && !inspectFirst) {
        turn.audit = true;
        if (cache?.version === turn.version && cache.stage === 'audit') turn.reviewViews = cache.views;
        if (reviewTargets(s, ctx.cwd).length) turn.reviewSubject = { id: turn.task };
      }
      cache = undefined;
      watchWork(s, turn, priorWork);
      if (turn.reviewSubject) turn.watch.ui = true;
      const task = s.workflow?.tasks.find((t) => t.id === turn.task);
      const chrome = pi.getAllTools?.().map((v) => v.name) || [];
      if (
        s.design?.research &&
        !inspectFirst &&
        ![searchName, fetchName].every(
          (name) =>
            pi.getAllTools().some((t) => t.name === name && annotated(t.annotations)) &&
            pi.getActiveTools().includes(name),
        )
      ) {
        return end(
          'paused',
          'Design research needs direct, read-only mcp__search__search and mcp__search__fetch_content. Enable the trusted search MCP provider, then /loop resume.',
        );
      }
      turn.calc = visualAccess(
        calcName,
        !!s.design &&
          !inspectFirst &&
          !turn.investigating &&
          !s.design.readbackOnly &&
          !s.reportRepair &&
          !s.baselineTurn,
      );
      const managed =
        !s.design &&
        !s.reportRepair &&
        !s.baselineTurn &&
        !webMode(s) &&
        ['execute', 'audit'].includes(s.workflow?.stage) &&
        !inspectFirst &&
        ['mcp__chrome__', 'mcp__chrome_devtools__'].some((ns) =>
          ['new_page', 'list_pages', 'close_page'].every((op) => chrome.includes(ns + op)),
        );
      if (visualAccess(tabName, !!managed)) {
        turn.tabs = tabs;
        turn.unmanaged = unmanaged;
      }
      turn.cleanup = visualAccess(
        cleanupName,
        !!(
          task &&
          cleanupRequested(s) &&
          !inspectFirst &&
          !s.baselineTurn &&
          !s.reportRepair &&
          s.workflow.stage === 'execute' &&
          !s.quarantine
        ),
      );
      const visualEnabled = turn.native || s.goalLoop;
      turn.visual = !!(task && visualEnabled && !inspectFirst && visualChecks(task).length);
      const shot =
        task &&
        visualEnabled &&
        !inspectFirst &&
        !s.reportRepair &&
        visualChecks(task).find((c) => c.kind === 'screenshot' && !c.existing);
      if (visualAccess(captureName, !!shot)) turn.capture = shot;
      turn.pixels = visualAccess(
        pixelName,
        !!(
          task &&
          visualEnabled &&
          !inspectFirst &&
          !s.reportRepair &&
          !probeRestricted(s, task) &&
          visualChecks(task).some((c) => c.kind === 'pixels')
        ),
      );
      if (task && !inspectFirst && !s.reportRepair && !webMode(s) && !s.design) {
        const checks = criteriaFor(s, task, ctx.cwd);
        turn.watch.ui =
          !!(s.goalLoop && turn.tabs?.size) ||
          checks.some((c) => ['browser', 'screenshot', 'pixels'].includes(c.kind));
        if (turn.watch.ui)
          turn.browserTools = chrome.filter((name) =>
            /^mcp__chrome(?:_devtools)?__(click|press_key)$/.test(name),
          );
        turn.activation = checks.find((c) => c.kind === 'running');
        if (turn.activation) Object.assign(turn, statusRoutes(pi.getAllTools(), task, turn.version));
      }
      s.inFlight = true;
      record(s, 'dispatch', {
        stage: s.design?.stage || s.workflow?.stage,
        task: s.workflow?.active,
        revision: turn.version,
      });
      if (!persist()) return;
      expected = iterationPrompt(s, turn, ctx.cwd);
      if (ctx.model?.contextWindow && expected.length > contextBudget(ctx, s) * 0.9) {
        expected = '';
        return end(
          'paused',
          'Provider context window too small for the active instructions and verification plan. Use a larger context model or move long requirements into a named brief.',
        );
      }
      pi.sendUserMessage(expected);
    } catch (error) {
      end('paused', 'Could not dispatch iteration. ' + error.message);
    }
  }
  pi.on('session_start', (_e, c) => {
    ctx = c;
    pages.clear();
    localPages.clear();
    interactions.clear();
    db = openStore(c.cwd);
    s = checkpointView(db.get());
    if (s?.phase === 'active') {
      let alive = true;
      try {
        process.kill(s.pid, 0);
      } catch (e) {
        alive = e.code !== 'ESRCH';
      }
      if (!alive) {
        halt(s, 'paused', 'Interrupted; inspect effects before retry.');
        persist();
      }
    }
    if (s) show();
  });
  pi.on('session_shutdown', () => {
    epoch++;
    try {
      if (owned) end('paused', 'Session closed; inspect effects before retry.');
      else if (unsaved) persist();
    } finally {
      cancel();
      db?.close();
    }
  });
  pi.on('input', (e) => {
    if (!owned || (e.source === 'extension' && e.text === expected)) return;
    if (!['interactive', 'rpc'].includes(e.source) || e.streamingBehavior !== 'steer') {
      end('paused', 'Other input took control.', true);
      return;
    }
    const note = e.text?.trim();
    if (!note) return;
    const kind = steerKind(note);
    if (kind === 'pause' || kind === 'stop') {
      end(
        kind === 'stop' ? 'stopped' : 'paused',
        kind === 'stop' ? 'Stopped by user.' : 'Paused by user.',
        true,
      );
      return { action: 'handled' };
    }
    try {
      s = revise(s, note, ctx.cwd);
      localPages.clear();
      cache = undefined;
      diagnostic = undefined;
      if (!persist()) return { action: 'handled' };
      if (kind === 'question')
        notify(resultsText(s, ctx.cwd) + '\nLast observed: ' + (s.actions.at(-1) || 'Nothing verified yet.'));
      else notify(`Goal updated immediately (revision ${s.goalVersion}).`);
      return { action: !inRun && !expected ? 'handled' : 'continue' };
    } catch (error) {
      notify('Steering not accepted: ' + error.message, 'error');
      return { action: 'handled' };
    }
  });
  pi.on('before_agent_start', (e, c) => {
    if (!owned) return;
    ctx = c;
    if (e.prompt !== expected || !expected) {
      end('paused', 'User or other extension took control.', inRun);
      return;
    }
    inRun = true;
    interactions.clear();
    expected = '';
  });
  pi.on('context', (e) => {
    const hint = inRun && guidance(s, turn);
    // After steering, intake and audit must not re-import superseded chat either.
    const work =
      turn?.offline ||
      (turn && (turn.task || s.goalVersion || s.goalLoop) && !webMode(s) && !turn.investigating);
    const budget = contextBudget(ctx, s);
    const projection = projectLoopContext(
      e.messages,
      s,
      owned && inRun ? `[pi-loop ${s.id} ${s.i}]` : null,
      (work ? Math.min(48000, budget) : budget) - (hint ? hint.length + 200 : 0),
      work,
    );
    // A read hook sees the file before projection. Only a frame actually
    // included for a vision-capable model can support a visual review.
    if (inRun && ctx.model?.input?.includes('image')) {
      for (const m of projection?.messages || e.messages) {
        if (
          m.role !== 'toolResult' ||
          m.toolName !== 'read' ||
          !m.toolCallId ||
          !m.content?.some?.((x) => x.type === 'image' && x.data)
        )
          continue;
        const r = turn.seen.findLast((r) => r.imageCall === m.toolCallId);
        if (r && !r.presented) {
          r.presented = true;
          rememberImage(s, turn, r, ctx.cwd);
        }
      }
    }
    if (!hint) return projection;
    // Feedback is transient. Never append synthetic user instructions to the session.
    return {
      messages: [
        ...(projection?.messages || e.messages),
        {
          role: 'custom',
          customType: 'pi-loop-focus',
          display: false,
          content: hint,
          timestamp: Date.now(),
        },
      ],
    };
  });
  pi.on('turn_start', () => {
    if (turn) {
      // Invalid tool names/arguments can fail in Pi before tool_call, so no
      // terminating gate result reaches the host. Never pay for that forever.
      if (turn.cutout && !turn.failure && !turn.proposal && turn.version === (s.goalVersion || 0)) {
        if (turn.fenced && !turn.schemaRepair)
          return end(
            'paused',
            'Controller could not close the tool batch. No new authority is needed.',
            true,
          );
        turn.fenced = true;
      }
      startBatch(turn);
      turn.batchSize = 0;
      delete turn.researchBatch;
      delete turn.researchCalls;
      delete turn.calcCalls;
      delete turn.calcBatch;
      delete turn.related;
      turn.batchCalls = 0;
      turn.batchMayMutate = false;
      delete turn.checkpointCall;
      delete turn.pixelCall;
      delete turn.captureCall;
      delete turn.requestedCheckpoint;
      delete turn.lookup;
      delete turn.scoped;
      delete turn.shot;
      delete turn.clicks;
      delete turn.browserParents;
    }
  });
  pi.on('tool_call', (e) => {
    if (draining) return { block: true, terminate: true, reason: 'Loop interruption in progress.' };
    if (!inRun) return;
    if (turn.version !== (s.goalVersion || 0))
      return {
        block: true,
        terminate: true,
        reason: 'Operator updated the goal. End this turn; the controller will dispatch the revised goal.',
      };
    if (turn.proposal || (turn.cutout && e.toolName !== checkpointName))
      return { block: true, terminate: true, reason: 'Work session closed. Await settlement.' };
    if (e.toolName === calcName) {
      if (
        !turn.calc ||
        turn.inspectFirst ||
        turn.investigating ||
        (!turn.calcBatch && (turn.batchSize !== 1 || turn.batchCalls)) ||
        !e.toolCallId ||
        e.parentToolCallId ||
        turn.calcCalls?.has(e.toolCallId)
      )
        return { block: true, reason: 'Use loop_calc alone during active design.' };
      (turn.calcCalls ??= new Set()).add(e.toolCallId);
      turn.batchCalls++;
      return;
    }
    if (e.toolName === cleanupName) {
      if (
        !turn.cleanup ||
        !e.toolCallId ||
        e.parentToolCallId ||
        turn.batchSize > 1 ||
        turn.batchCalls ||
        turn.cleanupCall ||
        turn.inspectFirst ||
        missingSources(s, turn.seen, ctx.cwd).length
      )
        return { block: true, reason: 'Use loop_cleanup alone after reading requirements.' };
      turn.cleanupCall = e.toolCallId;
      return;
    }
    if (e.toolName === tabName) {
      if (
        !turn.tabs ||
        !e.toolCallId ||
        e.parentToolCallId ||
        turn.batchSize > 1 ||
        turn.batchCalls ||
        turn.tabCall ||
        turn.inspectFirst
      )
        return { block: true, reason: 'Use loop_tabs alone during normal work.' };
      turn.tabCall = e.toolCallId;
      return;
    }
    const child = turn.tabChild;
    const managedChild =
      child &&
      e.parentToolCallId === child.parent &&
      e.toolName === child.name &&
      JSON.stringify(e.input) === JSON.stringify(child.input);
    if (child && e.parentToolCallId === child.parent && !managedChild)
      return { block: true, reason: 'Unexpected tab operation.' };
    // Only inventory and release are special. Input and the follow-up snapshot
    // must pass ordinary policy, replay checks and observation hooks.
    if (managedChild && /__(list_pages|close_page)$/.test(e.toolName)) {
      const close = e.toolName.endsWith('__close_page');
      const denied = replayReason(s, e, ctx.cwd, false, !close);
      if (denied) return { block: true, reason: denied };
      if (close) {
        journal(s, e.toolName, e.input, ctx.cwd, turn.seen, e.toolCallId, operationGuard(e, ctx.cwd));
        if (!persist()) return { block: true, terminate: true, reason: 'Could not save tab close intent.' };
      }
      return;
    }
    const tabOp = browserCall(e);
    if (['click', 'press_key'].includes(tabOp?.op)) turn.inputAttempted = true;
    if (tabOp?.op === 'close_page')
      return { block: true, reason: 'Never close an arbitrary tab. Use loop_tabs {} only for managed tabs.' };
    if (tabOp?.op === 'new_page' && !managedChild) {
      if (s.goalLoop && turn.tabs && typeof tabOp.args.url === 'string' && tabOp.args.url.startsWith('file:'))
        return {
          block: true,
          reason: 'Open workspace HTML with loop_tabs {url} so it can be reused and released safely.',
        };
      if (!unmanaged.has(e.parentToolCallId) && unmanaged.size + tabs.size >= tabLimit)
        return {
          block: true,
          reason:
            'Loop tab limit reached. Reuse an existing page. Only managed tabs can be released with loop_tabs {}.',
        };
    }
    if (e.toolName === captureName) {
      if (
        !turn.capture ||
        e.parentToolCallId ||
        turn.batchSize > 1 ||
        turn.batchCalls ||
        turn.captureCall ||
        turn.localPages.get(e.input?.pageId)?.task !== turn.task
      )
        return { block: true, reason: 'Use loop_capture alone on this task’s scoped workspace page.' };
      turn.captureCall = e.toolCallId;
      return;
    }
    if (e.toolName === pixelName) {
      if (
        !turn.pixels ||
        e.parentToolCallId ||
        turn.batchSize > 1 ||
        turn.batchCalls ||
        turn.pixelCall ||
        !turn.localPages.has(e.input?.pageId)
      )
        return { block: true, reason: 'Use loop_pixels alone on the scoped workspace page for this task.' };
      turn.pixelCall = e.toolCallId;
      return;
    }
    if (e.toolName === checkpointName) {
      if (turn.investigating)
        return {
          block: true,
          reason: 'Read-only recovery. Finish with one plain-text finding instead of a checkpoint.',
        };
      if (!turn.native || e.parentToolCallId || turn.batchCalls || turn.batchSize > 1 || turn.checkpointCall)
        return {
          block: true,
          terminate: !!turn.cutout,
          reason: 'Use loop_checkpoint alone after the work and its measurements.',
        };
      delete turn.requestedCheckpoint;
      turn.checkpointCall = e.toolCallId;
      return;
    }
    const available = pi.getAllTools();
    if (turn.refreshTools?.length) {
      const attempted = codeObservation(e, available)?.name || e.toolName;
      turn.refreshTools = turn.refreshTools.filter((name) => name !== attempted);
    }
    const decision = policy(
      s,
      managedChild && tabOp?.op === 'new_page' ? { ...e, input: { url: e.input.url } } : e,
      ctx,
      turn,
      available,
      !!managedChild,
    );
    if (s.goalLoop && decision.mutating && !decision.reason) {
      const missing = missingSources(s, turn.seen, ctx.cwd);
      if (missing.length) decision.reason = 'Read the required sources first: ' + missing.join(', ');
    }
    const route = decision.scoped && clickRoute(turn, browserCall(e));
    if (route && !decision.reason) {
      const task = s.workflow.tasks.find((t) => t.id === turn.task) || turn.reviewSubject;
      if (exhausted(task, turn, route)) Object.assign(decision, { reason: changeTarget, detour: 'control' });
      else if (e.toolName !== 'codemode') (turn.clicks ??= new Map()).set(e.toolCallId, route);
    }
    if (decision.reason) {
      if (decision.pause) end('paused', decision.reason, true);
      else if (!turn.investigating) {
        turn.watch.batch.denied = true;
        const cut = denyRoute(
          turn,
          decision.detour || 'unproductive',
          decision.detour === 'control' ? { toolName: 'click', input: route } : e,
        );
        if (turn.task && !turn.inspectFirst && !s.reportRepair)
          repeatedMethod(turn, 'repeatDenial', turn.route.last);
        if (cut) return { block: true, terminate: true, reason: decision.reason };
      }
      return { block: true, reason: decision.reason };
    }
    // Count a literal wrapper and its Chrome child once, before opening.
    // Reserve unknown outcomes too: a lost reply may still have opened a tab.
    if (tabOp?.op === 'new_page' && !managedChild && !unmanaged.has(e.parentToolCallId))
      unmanaged.add(e.toolCallId || randomUUID());
    if (decision.discovery) return;
    const repeated = (turn.task || turn.audit) && !turn.inspectFirst && repeatedRead(turn, e, ctx.cwd);
    if (repeated) {
      turn.cutout = 'reads';
      return {
        block: true,
        terminate: true,
        reason: `Unchanged read already observed (${repeated.digest}). Use the existing evidence or a narrower range.`,
      };
    }
    turn.batchCalls++;
    if (s.design?.research && researchTool(e.toolName))
      (turn.researchCalls ??= new Map()).set(e.toolCallId, {
        id: e.toolCallId,
        name: e.toolName,
        args: hash(JSON.stringify(e.input)),
      });
    if (decision.scoped && e.toolCallId && turn.batchSize <= 1) {
      const call = browserCall(e);
      if (managedChild && call.op === 'new_page') call.args = { url: call.args.url };
      const key = JSON.stringify(call);
      if (['click', 'press_key', 'evaluate_script'].includes(call.op)) {
        const page = localPages.get(call.args.pageId);
        if (page) delete page.measurement;
        turn.seen = turn.seen.filter((r) => r.kind !== 'pixels' || r.page !== call.args.pageId);
      }
      if (call.op === 'take_screenshot' && e.toolName === call.name && call.args.filePath)
        turn.shot = { id: e.toolCallId, key, targets: shotTargets(call.args, ctx.cwd) };
      if (
        turn.batchCalls === 1 &&
        (!e.parentToolCallId ||
          managedChild ||
          (turn.pixels && probeCall(call)) ||
          (turn.capture && call.op === 'take_screenshot'))
      )
        turn.scoped = { id: e.toolCallId, key, before: turn.seen };
      else if (turn.batchCalls === 2 && e.parentToolCallId === turn.scoped?.id && turn.scoped?.key === key)
        turn.scoped.child = e.toolCallId;
      else delete turn.scoped;
    } else delete turn.scoped;
    if (!decision.mutating) return;
    if (!decision.scoped && !decision.wrapper)
      for (const grant of localPages.values()) {
        delete grant.measurement;
        delete grant.pendingStep;
        delete grant.modes;
        delete grant.view;
      }
    turn.batchMayMutate = true;
    turn.possiblyChanged = true;
    turn.missing.clear();
    const guard = { ...operationGuard(e, ctx.cwd), task: turn.task };
    const session = decision.scoped && localPages.get(browserCall(e).args.pageId)?.session;
    if (session) guard.session = session;
    if (
      guard.inspection &&
      e.toolName === 'bash' &&
      e.toolCallId &&
      !e.parentToolCallId &&
      turn.batchCalls === 1 &&
      turn.batchSize <= 1
    ) {
      turn.lookup = { id: e.toolCallId, command: e.input.command, before: turn.seen };
    }
    if (decision.wrapper) {
      turn.wrappers.set(e.toolCallId, {
        cmd: e.input.command,
        wrapped: decision.wrapper,
        script: decision.call,
        before: turn.seen,
      });
      e.input.command = decision.wrapper;
    }
    if (
      turn.cleanup &&
      e.toolName === 'write' &&
      e.toolCallId &&
      turn.batchSize === 1 &&
      !e.parentToolCallId &&
      typeof e.input.content === 'string' &&
      workspaceOutput(e.input.path, ctx.cwd)
    ) {
      const path = localPath(e.input.path, ctx.cwd);
      if (/^\.(loop-tmp|build)\//.test(path) && !existsSync(resolve(ctx.cwd, path)))
        turn.newScratch = { id: e.toolCallId, path, stamp: hash(e.input.content) };
    }
    journal(s, e.toolName, e.input, ctx.cwd, turn.seen, e.toolCallId, guard);
    turn.seen = [];
    turn.repeatedReads = 0;
    if (!persist())
      return { block: true, terminate: true, reason: 'Mutation not started: intent checkpoint failed.' };
  });
  function reconcile(e, p) {
    if (
      (!turn.inspectFirst && !(e.toolName === 'read' && rejectedDesignEdit(s, ctx.cwd))) ||
      turn.batchMayMutate ||
      !reconcileRead(s, e, ctx.cwd, { keepCurrent: s.keepOnResume })
    )
      return true;
    if (s.keepOnResume && s.keptFiles?.includes(p)) s.baselineTurn = true;
    if (s.design && !s.pendingEffects.review && !unresolved(s) && !e.isError) s.design.claimed = true;
    if (!persist()) return false;
    if (s.pendingEffects.review) {
      const file = s.pendingEffects.review;
      if (s.pendingEffects.reviewCause === 'changed-since-rejection') {
        end(
          'paused',
          `Could not confirm the original ${file} after a rejected edit. Check for intervening changes or an incomplete read before resuming. No edit was credited.`,
          true,
        );
        return false;
      }
      const why =
        s.pendingEffects.reviewCause === 'truncated'
          ? ' was too large for one read.'
          : missingRead(e)
            ? ' is missing; a prior file may have been deleted.'
            : ' does not match the intended write.';
      end(
        'paused',
        'Target ' +
          file +
          why +
          ' The file was not overwritten. Restore the intended file or supply the missing source, then run /loop resume.',
        true,
      );
      return false;
    }
    turn.inspectFirst = unresolved(s);
    return true;
  }
  pi.on('tool_result', (event) => {
    const e = checkResult(event);
    if (!inRun) {
      // A result can arrive after abort was requested, before agent_settled.
      // Record its observation without restarting or awarding verification.
      if (draining && s?.pendingEffects && opaqueResult(s, e)) persist();
      return;
    }
    const { toolName: name, input } = e,
      local = browserCall(e);
    if (
      name === calcName ||
      name === cleanupName ||
      name === checkpointName ||
      name === pixelName ||
      name === captureName ||
      name === tabName
    )
      return;
    if (s.design?.research && researchTool(name)) {
      const authorized = turn.researchCalls?.has(e.toolCallId);
      if (authorized) turn.watch.stats.calls++;
      if (collectResearch(s, turn, e)) {
        turn.watch.batch.observed = true;
        turn.route = routeAfter(turn.route, { kind: 'observation' });
      }
      if (turn.version === (s.goalVersion || 0) && !turn.inspectFirst) {
        if (!persist()) return;
        const hint = [
          investigationHint(s),
          name === searchName || !s.design.research.pages.length || turn.related?.length
            ? researchHint(s)
            : '',
        ]
          .filter(Boolean)
          .join(' ');
        delete turn.related;
        if (hint && s.design.stage !== 'review' && authorized)
          return { content: [...(e.content || []), { type: 'text', text: '[Design controller] ' + hint }] };
      }
      return;
    }
    if (turn.tabChild?.parent && turn.tabChild.parent === e.parentToolCallId && name === turn.tabChild.name) {
      if (local?.op === 'list_pages') return;
      if (local?.op === 'new_page') local.args = { url: input.url };
      if (local?.op === 'close_page') {
        opaqueResult(s, e);
        localPages.delete(input.pageId);
        pages.delete(input.pageId);
        interactions.delete(input.pageId);
        persist();
        return;
      }
    }
    // A successful code-mode wrapper can contain a failed browser child.
    // Trust only the child for interaction state when both hooks fired.
    if (local && name === local.name && e.parentToolCallId)
      (turn.browserParents ??= new Set()).add(e.parentToolCallId);
    if (
      local &&
      !(name === 'codemode' && turn.browserParents?.has(e.toolCallId)) &&
      turn.version === (s.goalVersion || 0)
    ) {
      if (['close_page', 'navigate_page'].includes(local.op)) {
        localPages.delete(local.args.pageId);
        pages.delete(local.args.pageId);
        interactions.delete(local.args.pageId);
      }
      const opened = trackLocalPage(local, e, localPages, ctx.cwd);
      if (opened != null) {
        if (s.goalLoop) turn.watch.ui = true;
        interactions.delete(opened);
        const grant = localPages.get(opened);
        Object.assign(grant, {
          session: randomUUID(),
          task: turn.task,
          priorErrors: priorPageErrors(s, opened, grant.namespace),
        });
      }
      if (['click', 'press_key', 'fill', 'drag'].includes(local.op)) {
        const grant = localPages.get(local.args.pageId);
        // Older transports may expose only the literal result text. A
        // wrapper completion header alone never establishes interaction.
        const wrappedSuccess =
          name === 'codemode' &&
          e.content?.length === 1 &&
          /^(?:Successfully (?:clicked|pressed)|Clicked|Pressed)\b[^\r\n]*$/i.test(e.content[0].text || '') &&
          !/error|fail|timeout/i.test(e.content[0].text);
        const failed = e.isError || (name === 'codemode' && grant && !wrappedSuccess);
        actionOnPage(grant, local, turn.task, failed);
        if (failed) interactions.delete(local.args.pageId);
        else interactions.add(local.args.pageId);
      }
    }
    const sandbox = turn.wrappers.get(e.toolCallId),
      confined = !!sandbox && sandbox.wrapped === input?.command;
    if (confined && turn.batchCalls === 1) {
      // Keep previous evidence only after observing the actual isolated
      // invocation. Neither a requested wrapper nor an unreturned call counts.
      turn.seen = sandbox.before;
      if (e.isError) {
        const assertion = e.content
          ?.find((x) => x.type === 'text')
          ?.text?.match(/^AssertionError \[ERR_ASSERTION\]: ([^\r\n]{1,160})$/m);
        if (assertion)
          try {
            diagnostic = clean(assertion[1]);
          } catch {}
      }
    }
    if (sandbox) turn.wrappers.delete(e.toolCallId);
    const p = localPath(input?.path, ctx.cwd);
    const active = s.workflow?.tasks.find((t) => t.id === turn.task);
    if (!e.isError && ['write', 'edit'].includes(name)) {
      if (active && p && turn.version === (s.goalVersion || 0))
        active.touched = [...new Set([...(active.touched || []), p])];
      if (s.design && p === localPath(s.design.file, ctx.cwd)) s.design.claimed = true;
      if (s.reconciled && p) delete s.reconciled['path:' + p];
      if (s.uncreated) s.uncreated = s.uncreated.filter((v) => v !== p);
    }
    // Observe even mixed batches and failures, before any receipt-only early return.
    if (e.isError && e.parentToolCallId && turn.scoped?.child === e.toolCallId) turn.scoped.failed = true;
    noteClick(s, active || turn.reviewSubject, turn, e, local);
    const recorded = opaqueResult(
      s,
      e,
      confined,
      turn.version === (s.goalVersion || 0) ? ctx.cwd : undefined,
    );
    if (
      recorded &&
      turn.lookup &&
      turn.lookup.id === e.toolCallId &&
      turn.lookup.command === input?.command &&
      turn.batchCalls === 1
    ) {
      // Only a standalone, completed inspection can preserve current local
      // measurements. Never issue a receipt for the failed inspection itself.
      if (e.isError && turn.task) repeatedMethod(turn, 'repeatLookup', input.command);
      turn.seen = turn.lookup.before.filter((r) => reusable(r, ctx.cwd));
      delete turn.lookup;
    }
    const scope = turn.scoped;
    const scoped =
      !!scope &&
      !scope.failed &&
      !!e.toolCallId &&
      (scope.id === e.toolCallId || scope.child === e.toolCallId) &&
      scope.key === JSON.stringify(local) &&
      !e.isError &&
      turn.version === (s.goalVersion || 0);
    if (
      turn.shot &&
      turn.shot.id === e.toolCallId &&
      turn.shot.key === JSON.stringify(local) &&
      !e.isError &&
      turn.version === (s.goalVersion || 0) &&
      recorded &&
      local.op === 'take_screenshot' &&
      local.args.filePath &&
      active &&
      name === local.name &&
      visualChecks(active).some((c) => c.kind === 'screenshot')
    ) {
      const grant = localPages.get(local.args.pageId);
      const path = savedShot(turn.shot.targets, e, ctx.cwd),
        stamp = path && version(path, ctx.cwd);
      if (stamp && grant?.version && grant.version === version(grant.file, ctx.cwd)) {
        const capture = {
          path,
          revision: turn.version,
          versions: { [path]: stamp, [grant.file]: grant.version },
        };
        active.captures = [...(active.captures || []).filter((c) => c.path !== path), capture].slice(-64);
        if (!repeatedMethod(turn, 'repeatCapture', stamp))
          turn.watch.batch.interfaceChange = turn.watch.batch.observed = true;
        record(s, 'capture', { task: turn.task, path, stamp });
        turn.shot.saved = turn.watch.batch.saved = path;
      }
    }
    observeResult(s, turn, e, ctx.cwd, confined ? sandbox.cmd : undefined, local);
    if (recorded && !e.isError && s.goalLoop && turn.version === (s.goalVersion || 0)) {
      if (
        turn.cleanup &&
        name === 'write' &&
        turn.newScratch?.id === e.toolCallId &&
        turn.newScratch?.path === p &&
        p
      )
        rememberScratch(s, p, ctx.cwd, turn.newScratch.stamp);
      if (
        name === local?.name &&
        local.op === 'take_screenshot' &&
        turn.shot?.id === e.toolCallId &&
        turn.shot?.targets
      ) {
        const file = savedShot(turn.shot.targets, e, ctx.cwd);
        const grant = localPages.get(local.args.pageId);
        const stamp = file && version(file, ctx.cwd);
        if (stamp && turn.cleanup) rememberScratch(s, file, ctx.cwd, stamp);
        // Display-only index. A saved screenshot is not evidence of visual review.
        if (
          stamp &&
          grant?.version &&
          grant.task === turn.task &&
          grant.version === version(grant.file, ctx.cwd)
        ) {
          const asset = { path: file, versions: { [file]: stamp, [grant.file]: grant.version } };
          s.goalLoop.assets = [...(s.goalLoop.assets || []).filter((a) => a.path !== file), asset].slice(-24);
        }
      }
    }
    if (recorded && !persist()) return;
    if (name === 'tool_search') {
      if (
        webMode(s) &&
        /new_page|take_snapshot/.test(input?.query || '') &&
        (e.isError || e.content.some((x) => x.text?.includes('No matching tools found')))
      )
        turn.accessError = true;
      return;
    }
    if (webMode(s) && name.startsWith(browser) && e.isError) turn.accessError = true;
    if ((webMode(s) || s.workflow || s.design?.plan) && name === browser + 'new_page') {
      recordPage(e, pages);
      if (!scoped || !turn.tabCall || e.parentToolCallId !== turn.tabCall) return;
    }
    if (!turn.batchMayMutate && name === 'read' && p) {
      if (missingRead(e)) turn.missing.add(p);
      else if (!e.isError) {
        turn.missing.delete(p);
        if (p === s.triage) turn.triageFound = true;
      }
    }
    if (!reconcile(e, p)) return;
    const afterManagedInput =
      local?.op === 'take_snapshot' &&
      name === local.name &&
      turn.tabChild?.name === name &&
      e.parentToolCallId === turn.tabCall &&
      !!turn.tabCall &&
      turn.batchSize <= 1;
    if (
      !afterManagedInput &&
      turn.batchMayMutate &&
      (turn.batchCalls !== 1 || !['bash', 'powershell'].includes(name))
    ) {
      // A scoped action supersedes UI state, not unchanged files. Never
      // restore DOM or live status observations from before an interaction.
      if (scoped && !e.parentToolCallId && ['click', 'press_key'].includes(local.op)) {
        const prior = (turn.supersededUI ??= new Map());
        for (const r of scope.before)
          if (r.kind === 'browser' && r.page === local.args.pageId) {
            prior.set(r.digest, { page: r.page, session: r.session });
            if (prior.size > 32) prior.delete(prior.keys().next().value);
          }
      }
      turn.seen =
        scoped && (!e.parentToolCallId || turn.shot?.saved || e.parentToolCallId === turn.tabCall)
          ? scope.before.filter(
              (r) =>
                ((r.kind === 'read' || r.isolated) && reusable(r, ctx.cwd)) ||
                (s.goalLoop &&
                  local.op === 'take_screenshot' &&
                  r.kind === 'browser' &&
                  r.page === local.args.pageId &&
                  !!r.session &&
                  r.session === localPages.get(r.page)?.session &&
                  current(r, ctx.cwd)),
            )
          : [];
      return;
    }
    const page = local?.args?.pageId,
      url = pages.get(page),
      file = localPages.get(page);
    const pixels = scoped && probeCall(local) && !!file;
    const localRead =
      name === 'codemode' &&
      file &&
      (pixels || ['take_snapshot', 'list_console_messages', 'wait_for'].includes(local.op));
    if (file && version(file.file, ctx.cwd) !== file.version) return;
    const files = file ? [file.file] : [];
    const capture =
      name === 'read' &&
      active?.captures?.find((c) => c.path === p && c.revision === turn.version && current(c, ctx.cwd));
    if (capture) files.push(...Object.keys(capture.versions));
    const script = confined ? sandbox.script : invocation(input?.command, ctx.cwd);
    if (['bash', 'powershell'].includes(name) || page) {
      files.push(
        ...[
          ...(active?.inputs || []),
          ...(active?.touched || []),
          // Bind an existing artifact named by an old board at measurement time.
          ...(active?.outcome?.match(/[\w./-]+\.(?:html?|[cm]?js|tsx?|py|css|jsx|go|rs|rb|php)\b/gi) || []),
          ...(active?.inputs?.length ? [] : turn.inspectedFiles || []),
          ...(script?.args.slice(1) || []),
        ].map((x) => localPath(x, ctx.cwd)),
      );
    }
    const observation = codeObservation(e, pi.getAllTools());
    if (e.isError && (observation?.name || name.startsWith('mcp__'))) {
      // A failed refresh is not a current inactive observation for a start.
      const failed = invocationId(observation?.name || name, observation?.input || input);
      turn.seen = turn.seen.filter((r) => !r.observed || r.invocation !== failed);
    }
    const meta = {
      arguments: script?.args
        .slice(1)
        .map((x) => localPath(x, ctx.cwd))
        .filter(Boolean),
      script,
      isolated: confined,
      url,
      page,
      interacted: interactions.has(page),
      pixels,
      capture: !!capture,
      filtered:
        local?.op === 'list_console_messages' &&
        (local.args.pageIdx > 0 ||
          (local.args.types?.length > 0 && (local.args.types.includes('error') ? 'errors' : true))),
      files,
      observed:
        !!observation?.name ||
        (name.startsWith('mcp__') &&
          pi
            .getAllTools()
            .some(
              (t) =>
                t.name === name &&
                t.annotations?.readOnlyHint === true &&
                t.annotations?.destructiveHint !== true,
            )),
    };
    // Pi emits both the nested result and the literal code-mode transport.
    // One observation, one receipt: the wrapper's timing/header and appended
    // label are not another status reading or an independent measurement.
    const child =
      name === 'codemode' &&
      e.toolCallId &&
      (observation?.name || localRead) &&
      turn.seen.findLast((r) => r.parent === e.toolCallId && r.name === (observation?.name || local.name));
    if (
      child &&
      (e.isError || e.content?.some((x) => x.text?.includes('[Loop receipt ' + child.digest + ' ')))
    )
      return;
    const r =
      child ||
      receipt(
        localRead ? local.name : observation?.name || name,
        e,
        confined ? { ...input, command: sandbox.cmd } : localRead ? local.args : observation?.input || input,
        ctx.cwd,
        meta,
      );
    if (!r) return;
    if (!child) {
      if (file?.session) r.session = file.session;
      if (pixels && file?.session && name === local.name && file.task === turn.task && r.rows)
        file.measurement = r;
      if (e.parentToolCallId) r.parent = e.parentToolCallId;
      if (r.image) r.imageCall = e.toolCallId;
      if (localRead || observation?.name) r.name = 'codemode';
      if (active && r.subject && r.fullRead)
        turn.inspectedFiles = [...new Set([...(turn.inspectedFiles || []), r.subject])].slice(-12);
      if (s.workflow || s.design?.plan) markSource(planningScope(s), e, r, pages, ctx.cwd);
      if (!unresolved(s)) turn.inspectFirst = false;
      if (s.design) r.designOffset = input?.offset ?? 1;
      if (active && turn.activation && turn.version === (s.goalVersion || 0))
        profileReading(active, turn.activation, r, turn.version);
      observeUI(s, active || turn.reviewSubject, turn, r, local, file);
      if (
        s.goalLoop &&
        local?.op === 'take_snapshot' &&
        name === local.name &&
        !e.isError &&
        turn.version === (s.goalVersion || 0)
      )
        rememberView(turn, r, file);
      noteObservation(turn, r);
      turn.seen.push(r);
      if (s.goalLoop) rememberSource(s, turn.seen, r, ctx.cwd);
    }
    if (!s.goalLoop && !webMode(s) && !s.design)
      return {
        content: [
          ...e.content,
          {
            type: 'text',
            text: `${r.body === 'Command completed successfully' || r.image ? r.body + '\n' : ''}[Loop receipt ${r.digest} from ${r.name}. ${turn.native ? 'Use ID in evidence.' : 'Cite this id and match a short literal output excerpt verbatim. Put interpretation in note.'} A later mutation or ordinary shell call invalidates this receipt.]`,
          },
        ],
      };
  });
  pi.on('message_end', (e) => {
    if (!inRun || e.message.role !== 'assistant') return;
    if (!turn.watch.batch.response) {
      const tokens = noteUsage(turn, e.message.usage);
      response(turn, tokens);
      flushUsage(s, turn);
      if (tokens && !persist()) return;
    }
    delete turn.schemaRepair;
    const calls = e.message.content?.filter((x) => x.type === 'toolCall') || [];
    turn.batchSize = calls.length;
    turn.calcBatch =
      !!turn.calc && calls.length > 1 && calls.length <= 3 && calls.every((c) => c.name === calcName);
    turn.researchBatch =
      !!s.design?.research &&
      calls.length > 1 &&
      calls.length <= 3 &&
      calls.every((c) => researchTool(c.name));
    if (turn.native && calls.length === 1 && calls[0].name === checkpointName)
      turn.requestedCheckpoint = calls[0].id;
    turn.failure = failureOf(e.message);
    turn.last =
      e.message.stopReason === 'stop'
        ? e.message.content
            .filter((x) => x.type === 'text')
            .map((x) => x.text)
            .join('')
            .trim()
        : '';
  });
  pi.on('turn_end', (e) => {
    if (!owned || !inRun || turn.watch.batch.closed) return;
    // Pi rejects malformed arguments before tool_call. Grant a bounded
    // checkpoint-only correction, never another workspace action or credit.
    if (
      turn.requestedCheckpoint &&
      !turn.failure &&
      !turn.proposal &&
      turn.version === (s.goalVersion || 0) &&
      e?.toolResults?.length === 1 &&
      e.toolResults[0].toolCallId === turn.requestedCheckpoint &&
      e.toolResults[0].toolName === checkpointName &&
      e.toolResults[0].isError &&
      (turn.schemaFailures || 0) < 2
    ) {
      turn.schemaFailures = (turn.schemaFailures || 0) + 1;
      turn.schemaRepair = true;
      record(s, 'checkpoint-repair', { task: turn.task, attempt: turn.schemaFailures });
    }
    // Pi's continue:false cannot stop natural tool continuation. Fence the
    // next batch, allowing a final standalone checkpoint, without ctx.abort().
    const mode = finishBatch(s, turn);
    if (!persist()) return;
    if (mode)
      notify(
        activityLine(s) +
          (mode === 'focus'
            ? '\nChanging approach now.'
            : '\nClosing this investigation. Current evidence can still be submitted.'),
        'warning',
      );
  });
  pi.on('agent_settled', (e) => {
    draining = false;
    if (!inRun || !owned) return;
    if (e.aborted) {
      // Pi exposes a cancellation bit here, not the identity of its source.
      record(s, 'interrupted', { via: 'agent_settled', task: turn?.task });
      return end('paused', 'Interrupted: Pi aborted the turn. The cancellation source was not reported.');
    }
    inRun = false;
    try {
      saveHandoff(s, turn);
      const verified = settleTurn(s, turn, ctx);
      cache = handoffReceipts(s, turn);
      if (
        s.goalLoop &&
        s.workflow.stage === 'audit' &&
        s.phase === 'active' &&
        !s.needsInspection &&
        turn.version === (s.goalVersion || 0)
      ) {
        cache ??= { stage: 'audit', task: null, version: turn.version, receipts: [] };
        cache.views = turn.audit ? turn.reviewViews : acceptedViews(turn);
      }
      if (!turn.failure && turn.version === (s.goalVersion || 0)) priorWork = turn.watch;
      if (s.retry)
        notify(
          `Provider ${s.retry.kind}; retry ${s.retry.attempt} at ${new Date(s.retry.at).toISOString()}. Work is saved. /loop pause cancels the retry.`,
          'warning',
        );
      turn = null;
      finishDispatch(verified);
    } catch (error) {
      end(
        'paused',
        'Checkpoint validation failed. Inspect current effects before resuming: ' + error.message,
      );
    }
  });
  pi.registerCommand('loop', {
    description:
      'start [--web-only|--board] [--iterations=N] [--minutes=M] [--from=FILE] [GOAL] | plan [--from=FILE] [TASK or URL] | design [--research] [--from=FILE] IDEA | status | results | history | pause | resume [--until-done] [clarification] | stop',
    handler: async (args, c) => {
      ctx = c;
      const [, cmd = '', text = ''] = args.trim().match(/^(\S+)(?:\s+([\s\S]*))?$/) || [];
      try {
        if (!owned) {
          const saved = db.get();
          if (unsaved && (saved?.rev || 0) === (s?.rev || 0)) {
            if (!persist()) return;
          } else {
            s = checkpointView(saved);
            unsaved = false;
          }
        }
        if (cmd === 'results') return notify(resultsText(s, c.cwd));
        if (cmd === 'history')
          return notify(
            s && db.history
              ? db
                  .history(s.id)
                  .map((e) => `#${e.seq} iteration ${e.iteration} ${e.kind} ${JSON.stringify(e.data)}`)
                  .join('\n') || 'No recorded events yet.'
              : 'No workspace loop.',
          );
        if (cmd === 'status' || !cmd) return show(true);
        if (s?.phase === 'active' && !owned) throw Error('Another Pi window owns this run.');
        if (cmd === 'pause' || cmd === 'stop') {
          if (!s || !['active', 'paused'].includes(s.phase)) throw Error('No controllable run.');
          return end(
            cmd === 'stop' ? 'stopped' : 'paused',
            cmd === 'stop' ? 'Stopped by user.' : 'Paused by user.',
            true,
          );
        }
        if (!['start', 'design', 'plan', 'resume'].includes(cmd))
          throw Error('Use /loop design, plan, start, status, results, history, pause, resume or stop.');
        if (cmd === 'resume' && s?.phase === 'paused' && !c.isIdle()) {
          const session = epoch,
            id = s.id,
            rev = s.rev;
          notify('Resume requested; waiting for Pi to settle.');
          await c.waitForIdle();
          if (session !== epoch) return;
          const saved = db.get();
          if (owned || saved?.phase !== 'paused' || saved.id !== id || saved.rev !== rev)
            throw Error('Run changed while waiting; check /loop status.');
          s = saved;
        }
        if (!c.isIdle() || c.hasPendingMessages())
          throw Error('Pi still has pending work. Let it finish or clear the queue, then retry.');
        draining = false;
        if (cmd === 'resume') {
          const history = s?.workflow?.tasks.some(
            (t) => t.previous?.proof?.length && t.verifiedCriteria?.length && t.state !== 'verified',
          )
            ? db.history?.(s.id, 2048)
            : undefined;
          s = continueRun(s, text, c.cwd, history);
          bindLegacyGuards(s, c);
          if (!text) restoreLeads(s, c, db);
        } else {
          if (s && ['active', 'paused'].includes(s.phase))
            throw Error('Stop or resume the existing run first.');
          s = begin(cmd, text, c.cwd, s?.rev || 0, s);
          pages.clear();
          localPages.clear();
          interactions.clear();
        }
        if (!persist()) return;
        owned = true;
        if (s.left !== null)
          deadline = setTimeout(() => {
            if (owned) end('paused', 'Elapsed-time limit; inspect any partial effects.', true);
          }, remaining(s));
        schedule();
        show();
      } catch (error) {
        notify(error.message, 'error');
      }
    },
  });
}
