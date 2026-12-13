// Policy decisions have no checkpoint side effects. The controller must persist
// an intent before returning permission for any potentially mutating call.
import { consequential } from './core.mjs';
import { duplicate, localPath } from './verification.mjs';
import { webMode, webAllowed } from './web.mjs';
import { designGate } from './design.mjs';
import { flowGate, inspectAllowed } from './workflow.mjs';
import { isolateTest, searchOnly } from './heal.mjs';
import { invocation } from './execution.mjs';
import { browserCall, localBrowserAllowed, newWorkspaceFile } from './local-checks.mjs';
import { codeObservation, replayReason } from './recovery.mjs';
import { offlineTask } from './scope.mjs';
import { isAbsolute } from 'node:path';
import { workspaceOnly, workspaceOutput } from './boundary.mjs';

export const builtinRead = (name) => ['read', 'grep', 'ls', 'find'].includes(name);
export function policy(s, e, ctx, turn, tools) {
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
  const workspacePage = localBrowserAllowed(local, localPages, cwd);
  const browserLookup =
    offline &&
    /\bbrowser\b/i.test(offline.acceptance) &&
    ((name === 'tool_search' && /\b(?:browser|chrome)\b|mcp__chrome/i.test(input?.query || '')) ||
      (codeObservation(e)?.discovery && /mcp__chrome/.test(input.code)));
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
  const localRead =
    workspacePage && ['take_snapshot', 'list_console_messages', 'wait_for'].includes(local.op);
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
  const browsing =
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
  const auditObservation =
    s.workflow?.stage === 'audit' &&
    browserRead &&
    local &&
    (pages.has(local.args.pageId) || localPages.has(local.args.pageId));
  if (s.workflow && !auditObservation) {
    const reason = flowGate(s, { ...e, isolatedCheck: !!wrapper }, pages, cwd);
    if (reason) return block(reason);
  }
  if (s.design) {
    const reason = designGate(s, e, cwd, seen);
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
        'Workspace-only request. Skip cleanup and opaque commands. Use built-in tools, a direct isolated node tests/file.cjs if available, or a fresh workspace browser page. Do not retry this method.',
    };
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
  const replay = replayReason(s, e, cwd, wrapper, inspection || localRead || browserRead);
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
  return { mutating: !inspection && !browsing, wrapper, call, localRead };
}
