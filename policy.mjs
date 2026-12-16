// Policy decisions have no checkpoint side effects. The controller must persist
// an intent before returning permission for any potentially mutating call.
import { consequential } from './core.mjs';
import { duplicate, localPath } from './verification.mjs';
import { webMode, webAllowed } from './web.mjs';
import { planAccess } from './planning.mjs';
import { designGate } from './design.mjs';
import { researchGate, researchTool } from './research.mjs';
import { flowGate, inspectAllowed } from './workflow.mjs';
import { isolateTest, searchOnly } from './heal.mjs';
import { invocation } from './execution.mjs';
import { criteriaFor, invocationId, covers, version } from './evidence.mjs';
import { workload, boundWorkload, boundProgress, checkedStart } from './workload.mjs';
import { browserCall, localBrowserAllowed, newWorkspaceFile, shotTargets } from './local-checks.mjs';
import { probeCall, probeRestricted, visualChecks } from './visual.mjs';
import { codeObservation, replayReason } from './recovery.mjs';
import { offlineTask } from './scope.mjs';
import { isAbsolute } from 'node:path';
import { workspaceOnly, workspaceOutput } from './boundary.mjs';
import { reviewAllowed } from './review.mjs';

export const builtinRead = (name) => ['read', 'grep', 'ls', 'find'].includes(name);
export function policy(s, e, ctx, turn, tools, managedChild = false) {
  const { cwd } = ctx,
    { toolName: name, input } = e,
    p = localPath(input?.path, cwd);
  const { pages, localPages, seen, missing } = turn;
  const block = (reason) => ({ reason });
  const known = tools.find((t) => t.name === name)?.annotations;
  const local = browserCall(e);
  const strict = workspaceOnly(s);
  const fileTool = ['write', 'edit'].includes(name);
  const destination = local?.args?.filePath ?? input?.filePath;
  if (
    (fileTool && !workspaceOutput(input?.path, cwd)) ||
    (destination != null && (!workspaceOutput(destination, cwd) || (strict && !isAbsolute(destination))))
  )
    return block(
      'Workspace boundary: use a regular, unlinked workspace file. Browser output paths must be absolute inside this workspace. Do not clean up external files.',
    );
  // A prerequisite edit can invalidate the board mid-turn. It must never
  // relax the scope of the dispatch that issued that edit.
  const offline = turn.offline || offlineTask(s);
  if (local?.op === 'take_screenshot' && destination != null && !shotTargets(local.args, cwd).length)
    return block(
      'The target or a possible format variant is unsafe or already exists. ' +
        (turn.capture
          ? 'Use loop_capture alone with pageId and a short scene label for an unused PNG path.'
          : 'Use a new absolute workspace screenshot path with explicit format and matching extension. Inspect existing captures first.'),
    );
  const workspacePage = localBrowserAllowed(local, localPages, cwd);
  const active =
    s.workflow?.stage === 'execute' &&
    s.workflow.tasks.find((t) => t.id === (turn.task || s.workflow.active));
  if (name === 'write' && p && active?.touched?.includes(p) && version(p, cwd) && !covers(seen, p, cwd))
    return block(
      `You already changed ${p}. Do not start over. Read the relevant current lines and use edit. A full replacement requires a complete current read first.`,
    );
  const probe = workspacePage && probeCall(local);
  if (
    probe &&
    (!active ||
      probeRestricted(s, active) ||
      !visualChecks(active).some((c) => c.kind === 'pixels') ||
      s.reportRepair ||
      turn.inspectFirst)
  )
    return block('The scoped canvas measurement requires an active pixel check.');
  const browserLookup =
    offline &&
    ((name === 'tool_search' && /\b(?:browser|chrome)\b|mcp__chrome/i.test(input?.query || '')) ||
      (codeObservation(e)?.discovery && /mcp__chrome|\bchrome\b/i.test(input.code))) &&
    criteriaFor(s, offline, cwd).some((c) => ['browser', 'screenshot', 'pixels'].includes(c.kind));
  if (
    offline &&
    !workspacePage &&
    !browserLookup &&
    (name === 'tool_search' ||
      name === 'codemode' ||
      name.startsWith('mcp__') ||
      (['bash', 'powershell'].includes(name) &&
        /(?:https?:\/\/|(?:^|[;&|\s])(?:curl|wget|ssh|scp|sftp|Invoke-WebRequest|Invoke-RestMethod)(?=\s|$))/i.test(
          input?.command || '',
        )))
  )
    return {
      reason: `${offline.id} is offline. Skip service discovery and live checks. Use read, grep, ls, find or a direct workspace test instead. Do not retry this route.`,
      detour: 'offline',
    };
  if (
    strict &&
    !webMode(s) &&
    s.workflow?.stage === 'execute' &&
    local &&
    !workspacePage &&
    [
      'new_page',
      'navigate_page',
      'click',
      'press_key',
      'take_snapshot',
      'wait_for',
      'take_screenshot',
      'evaluate_script',
      'list_console_messages',
    ].includes(local.op)
  )
    return {
      detour: 'workspace',
      reason:
        'Workspace browser: open a fresh tab with new_page({"url":"file:///absolute/workspace/file.html"}). Use its returned pageId for snapshot, click, press_key and console checks, not an old tab or page scripts.',
    };
  const localRead =
    probe || (workspacePage && ['take_snapshot', 'list_console_messages', 'wait_for'].includes(local.op));
  const browserRead =
    /^mcp__chrome(?:_devtools)?__(?:take_snapshot|list_console_messages)$/.test(name) && !input.filePath;
  const wrappedRead = codeObservation(e, tools);
  const inspection =
    !!wrappedRead ||
    builtinRead(name) ||
    (name.startsWith('mcp__') &&
      known?.readOnlyHint === true &&
      known?.destructiveHint !== true &&
      !input.filePath);
  const planLink = planAccess(s, e, pages, inspectAllowed);
  const browsing =
    planLink ||
    localRead ||
    browserRead ||
    (webMode(s) && webAllowed(e, pages)) ||
    (s.workflow && inspectAllowed(s, e, pages, cwd));
  const check =
    name === 'bash' &&
    typeof e.toolCallId === 'string' &&
    !s.design &&
    !webMode(s) &&
    (s.quarantine ||
      strict ||
      offline ||
      s.workflow?.stage === 'audit' ||
      /\boffline\b|do not start live/i.test([s.goal, s.scope, s.criteria].join(' ')));
  const call = check ? invocation(input.command, cwd) : null;
  const wrapper = call?.fixture ? isolateTest(input.command, cwd, call) : null;
  if (turn.investigating && !builtinRead(name))
    return block('Recovery only. Use built-in read/ls/find/grep tools; do not replay anything.');
  if (s.baselineTurn && !builtinRead(name))
    return block('Recovery turn is inspection only. Read remaining pending files.');
  const query = wrappedRead?.name ? wrappedRead : name.startsWith('mcp__') && inspection && { name, input };
  // Only exact child calls made by loop_tabs may exercise a reviewed local
  // artifact. Never treat input or opening the document as read-only.
  const reviewTab = local && turn.tabs?.get(local.args.pageId);
  const reviewAction =
    managedChild &&
    workspacePage &&
    local.name === name &&
    !!turn.tabCall &&
    turn.tabCall === e.parentToolCallId &&
    (local.op === 'new_page'
      ? reviewAllowed(s, turn, local.args.url, cwd)
      : ['click', 'press_key'].includes(local.op) &&
        reviewTab?.review &&
        reviewTab.session === localPages.get(local.args.pageId)?.session &&
        reviewAllowed(s, turn, reviewTab.url, cwd, true));
  const auditObservation =
    s.workflow?.stage === 'audit' &&
    ((browserRead &&
      local &&
      (s.goalLoop ? workspacePage : pages.has(local.args.pageId) || localPages.has(local.args.pageId))) ||
      (query &&
        !destination &&
        !query.input.sourcePath &&
        s.workflow.tasks.some((t) => {
          const check = workload(s, t);
          const key = invocationId(query.name, query.input);
          return (
            (check && boundWorkload(t, check)?.invocation === key) || boundProgress(t)?.invocation === key
          );
        })));
  if (s.workflow && !auditObservation && !reviewAction) {
    const reason = flowGate(s, { ...e, isolatedCheck: !!wrapper }, pages, cwd);
    if (reason)
      return block(
        turn.reviewSubject
          ? 'Review only. Use loop_tabs {"evidence":true} for recorded observations or loop_tabs on the approved local document. No server, direct navigation, scripts or edits.'
          : reason,
      );
  }
  if (s.design) {
    const reason = planLink
      ? undefined
      : s.design.research && researchTool(name)
        ? researchGate(s, e, turn, known)
        : designGate(s, e, cwd, seen);
    if (reason) return block(reason);
    if (turn.batchMayMutate || (['edit', 'write'].includes(name) && turn.batchCalls))
      return block('Design mutations must run alone; issue a separate read afterwards.');
  }
  if (webMode(s) && !webAllowed(e, pages))
    return block('Web-only goal: use HTTPS new_page and take_snapshot on that new tab, not local files.');
  if (name === 'tool_search') return { discovery: true };
  if (((s.triage && !turn.triageFound) || turn.inspectFirst) && !builtinRead(name) && !browsing)
    return block(
      'Inspect the pending target with a full read before retrying: ' +
        (s.triage || s.pendingEffects?.paths?.join(', ') || 'current state'),
    );
  if (
    s.reportRepair &&
    !builtinRead(name) &&
    !browserRead &&
    !localRead &&
    !(webMode(s) && webAllowed(e, pages))
  )
    return block('Repair the previous report with a fresh inspection before changing anything else.');
  if (
    strict &&
    !fileTool &&
    !builtinRead(name) &&
    !wrapper &&
    !workspacePage &&
    !browsing &&
    !(name === 'bash' && searchOnly(input.command)) &&
    !(inspection && !destination && (name === 'codemode' || name.startsWith('mcp__')))
  )
    return {
      detour: 'workspace',
      reason:
        turn.cleanup && name === 'bash' && /\b(?:rm|unlink|rmdir)\b/.test(input.command)
          ? 'No shell deletion. Use loop_cleanup {} to list eligible scratch files. Preserve and disclose all others. Continue functional work.'
          : 'Workspace-only request. Skip cleanup and opaque commands. Use built-in tools, a direct isolated node tests/file.cjs if available, or a fresh workspace browser page. Do not retry this method.',
    };
  const activation = active && workload(s, active);
  // A read-only annotation must not exempt an obvious start from preflight
  // or let it skip mutation journaling by pretending to be a status check.
  if (
    activation?.preflight &&
    query &&
    /__(?:\w+_)*(?:start|restart|launch|reload|deploy)(?:_|$)/i.test(query.name)
  )
    return block('Conflicting tool annotations: use a genuine status observation and avoid a duplicate.');
  // A status-like name is not a read-only declaration. In particular, a
  // local bridge can write a reserved slot even to return a state snapshot.
  const candidate =
    name === 'codemode' ? input?.code?.trim().match(/^return\s+await\s+tools\.(mcp__\w+)\(/)?.[1] : name;
  if (
    activation?.preflight &&
    !inspection &&
    /^mcp__\w+__\w*(?:state|status|snapshot|telemetry|runtime)$/.test(candidate || '')
  )
    return block(
      'Status request not executed: this call is not confirmed read-only. A bridge may write state. Use an authorized, read-only annotated runner status instead. No start or duplicate was attempted by this check.',
    );
  if (
    activation?.preflight &&
    !inspection &&
    !wrapper &&
    !(name === 'bash' && searchOnly(input.command)) &&
    (turn.batchSize > 1 || !checkedStart(s, activation, e, seen, invocationId))
  )
    return block(
      'Avoid a duplicate. First identify the requested workload with a current read-only check. Only a confirmed inactive matching target can be started, alone; no other changes.',
    );
  if (consequential(name, input))
    return {
      pause: !s.quarantine,
      reason: 'Consequential action needs explicit review outside the loop; inspect effects before resuming.',
    };
  if (
    s.forbiddenPaths?.some(
      (file) =>
        (['write', 'edit'].includes(name) && file === p) ||
        (!inspection &&
          ['bash', 'powershell', 'codemode'].includes(name) &&
          String(input.command || input.code || '')
            .toLowerCase()
            .includes(file.toLowerCase())),
    )
  )
    return block('The operator canceled work on this target. Follow the effective request.');
  if (duplicate(s, name, input, cwd))
    return block('That exact change was already reconciled. Do not replay it. Inspect current state.');
  // Check both the transport and its exact inner operation. A single scoped
  // browser call is not a replay of an unrelated old code-mode program.
  const wrappedPage = workspacePage && name === 'codemode';
  const grant = workspacePage && localPages.get(local.args.pageId);
  const fresh =
    workspacePage &&
    (local.op === 'new_page' ? 'open' : grant?.version && (grant.session ? grant : 'fresh-page'));
  const replay =
    replayReason(
      s,
      e,
      cwd,
      wrapper,
      !reviewAction && (inspection || localRead || browserRead || wrappedPage),
      fresh,
    ) ||
    (wrappedPage &&
      replayReason(s, { toolName: local.name, input: local.args }, cwd, false, localRead, fresh)) ||
    (wrappedRead?.name &&
      replayReason(s, { toolName: wrappedRead.name, input: wrappedRead.input }, cwd, false, true));
  if (replay)
    return {
      reason: replay + ' Use a different, read-only route; do not probe the same restriction again.',
      detour: 'replay',
    };
  if (
    s.workflow?.tasks.find((t) => t.id === s.workflow.active)?.recheck &&
    !inspection &&
    !browsing &&
    !wrapper &&
    !(name === 'bash' && searchOnly(input.command)) &&
    !workspacePage
  )
    return block(
      'Recheck existing work first. Inspect relevant files or run an isolated check. Report working with evidence and the unmet condition before implementing or running a normal test.',
    );
  if (s.uncreated?.includes(p) && name === 'write' && !newWorkspaceFile(input.path, cwd))
    return block('A file now occupies this path. Read it before making a targeted edit.');
  if (
    s.keptFiles?.includes(p) ||
    (s.quarantine?.journal?.lostUncertain && ['write', 'edit'].includes(name))
  ) {
    if (name === 'write' && !(missing.has(p) && newWorkspaceFile(input.path, cwd)))
      return block(
        'Preserve the file. Use a targeted edit after reading it, or confirm absence before creating a new file.',
      );
    if (
      name === 'edit' &&
      !(
        Array.isArray(input.edits) &&
        input.edits.length &&
        input.edits.every(
          (x) =>
            typeof x.oldText === 'string' &&
            x.oldText.length &&
            seen.some((r) => r.name === 'read' && r.subject === p && r.body.includes(x.oldText)),
        )
      )
    )
      return block('Read the current passages first, then edit only the inspected text.');
  }
  const capture = workspacePage && local.op === 'take_screenshot' && local.args.filePath;
  return {
    mutating: !!reviewAction || !!capture || (!inspection && !browsing),
    wrapper,
    call,
    localRead,
    scoped: workspacePage,
  };
}
