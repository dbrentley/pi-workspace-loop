import { clean, halt, hash } from './core.mjs';
import { healingDecision, callFingerprint, searchOnly } from './heal.mjs';
import { record } from './ledger.mjs';
import { unresolved } from './verification.mjs';
import { executions } from './execution.mjs';
import { bindHistory } from './session-history.mjs';

export function failureOf(msg) {
  const error = msg?.errorMessage || '';
  if (msg?.stopReason === 'length') return { kind: 'truncation' };
  if (msg?.stopReason === 'aborted') return { kind: 'aborted' };
  if (msg?.stopReason !== 'error') return null;
  if (
    /\b(?:401|403)\b|unauthori[sz]ed|invalid api key|permission denied|authentication failed|insufficient.quota/i.test(
      error,
    )
  )
    return { kind: 'credentials' };
  if (
    /context (?:window|length|overflow)|context_length_exceeded|too many (?:input )?tokens|prompt (?:is )?too long/i.test(
      error,
    )
  )
    return { kind: 'context' };
  const hint = error.match(
    /(?:retry[- ]after|retry in|try again in)[: =]*(\d+(?:\.\d+)?)\s*(ms|m(?:inutes?)?|s)?/i,
  );
  const after = hint
    ? Math.ceil(+hint[1] * (hint[2] === 'ms' ? 1 : hint[2]?.startsWith('m') ? 60000 : 1000))
    : 0;
  if (/\b429\b|rate.limit|too many requests/i.test(error)) return { kind: 'rate-limit', after };
  if (/\b(?:400|404|422)\b|invalid (?:model|request)|model not found/i.test(error))
    return { kind: 'configuration' };
  return { kind: 'transport', after };
}
export function retryProvider(s, failure) {
  const { kind, after = 0 } = failure;
  if (kind === 'aborted') {
    record(s, 'interrupted', { via: 'assistant', task: s.workflow?.active });
    return halt(
      s,
      'paused',
      'Interrupted: the response was aborted. The cancellation source was not reported.',
    );
  }
  if (kind === 'credentials' || kind === 'configuration')
    return halt(
      s,
      'paused',
      `Provider ${kind} need attention. Check the selected model and access in Pi, then resume. Do not paste credentials.`,
    );
  if (kind === 'context') {
    s.contextPressure = (s.contextPressure || 0) + 1;
    if (s.contextPressure > 3)
      return halt(
        s,
        'paused',
        'Provider context window still too small for the current instructions. Select a larger context model or supply a shorter brief.',
      );
  }
  const attempt = s.retry?.kind === kind ? s.retry.attempt + 1 : 1;
  if (kind === 'truncation' && attempt > 3)
    return halt(
      s,
      'paused',
      'Provider output limit repeatedly cut off the short report. Increase the output limit or change models.',
    );
  const delay =
    kind === 'context' || kind === 'truncation'
      ? 350
      : Math.max(
          after,
          Math.min(300000, (kind === 'rate-limit' ? 15000 : 1000) * 2 ** Math.min(attempt - 1, 10)),
        );
  s.retry = { kind, attempt, at: Date.now() + delay };
  record(s, 'retry', s.retry);
}

export function parseReport(text) {
  const src = text.trim();
  if (src.endsWith('\n```')) {
    const lines = src.split(/\r?\n/);
    lines.pop();
    for (let i = lines.length - 1; i >= 0; i--)
      if (/^```(?:json)?[ \t]*$/i.test(lines[i])) return JSON.parse(lines.slice(i + 1).join('\n'));
    throw new SyntaxError('Missing opening JSON fence');
  }
  // Parse once, starting at the first object. No scanning back into a broken
  // object or choosing between competing examples, no trailing commentary.
  const prefix = src.match(/^[^{}\[\]`]*?\r?\n\s*(?=\{)/);
  return JSON.parse(prefix ? src.slice(prefix[0].length) : src);
}

// Code mode is a transport, not a permission. Only parse a single literal
// discovery call or an exact, known read-only MCP call. Never execute its JS.
export function codeObservation(e, tools = []) {
  if (e.toolName !== 'codemode' || typeof e.input?.code !== 'string') return;
  const code = e.input.code.trim();
  const lookup = /^return\s+await\s+(?:api|describeNamespace|describeTool|searchTools)\(([^()]*)\);?$/.exec(
    code,
  );
  if (lookup && lookup[1].split(',').every((v) => /^\s*(['"])[\w .:/-]+\1\s*$/.test(v)))
    return { discovery: true };
  const m = /^return\s+await\s+tools\.(mcp__\w+)\((\{[\s\S]*\})\);?$/.exec(code);
  if (!m) return;
  const hint = tools.find((t) => t.name === m[1])?.annotations;
  if (hint?.readOnlyHint !== true || hint.destructiveHint === true) return;
  try {
    const input = JSON.parse(m[2], (k, v) => {
      if (['filePath', 'sourcePath', '__proto__', 'constructor', 'prototype'].includes(k)) throw Error();
      return v;
    });
    return { name: m[1], input };
  } catch {}
}

export function bindLegacyGuards(s, ctx) {
  bindHistory(s, ctx, operationGuard);
}

export function operationGuard(e, cwd) {
  const name = e.toolName,
    input = e.input || {};
  const scripts = ['bash', 'powershell'].includes(name) ? executions(input.command, cwd) : [];
  const inspection = (name === 'bash' && searchOnly(input.command)) || codeObservation(e)?.discovery;
  // Preserve the exact bytes of a lookup identity. Normalizing whitespace
  // would hide a newline separating two commands in a rewritten result.
  const command =
    typeof input.command === 'string'
      ? hash(inspection ? input.command : input.command.trim().replace(/\s+/g, ' '))
      : null;
  const target = input.pageId ?? input.url ?? input.path ?? input.requestId ?? input.id;
  return {
    fingerprint: callFingerprint(name, input),
    subjects: scripts.map((p) => hash(p)),
    ...(command ? { command } : {}),
    ...(target != null ? { resource: hash(String(target)) } : {}),
    ...(inspection ? { inspection: true } : {}),
  };
}
// A Chrome process can reuse tab numbers. Bind only already-set-aside,
// identified click/key errors to the history predating this observed open.
// An unknown, pending, exact or subsequently failed action still wins.
export function priorPageErrors(s, pageId, namespace) {
  const prior = new Set(),
    resource = hash(String(pageId));
  for (let hold = s.quarantine; hold; hold = hold.previous)
    for (const op of hold.journal?.operations || [])
      if (
        op.result === 'error' &&
        op.resource === resource &&
        op.fingerprint &&
        [namespace + 'click', namespace + 'press_key'].includes(op.tool)
      )
        prior.add(op.fingerprint);
  return prior;
}
export function replayReason(s, e, cwd, isolated, observation = false, localScope) {
  const guard = operationGuard(e, cwd);
  const blocked =
    'This operation belongs to a previously recovered attempt. Inspect current state; do not repeat an unconfirmed action.';
  if (s.doNotReplay?.includes(guard.fingerprint)) return blocked;
  if (isolated || guard.inspection || ['read', 'ls', 'find', 'grep', 'tool_search'].includes(e.toolName))
    return;
  const unknown =
    'An older action lacks a reliable identity. Use built-in read, grep, find, ls or an isolated workspace test. A blocked method is not a blocked task.';
  const journals = [];
  if (s.pendingEffects?.opaque)
    journals.push({
      ...s.pendingEffects,
      operations: s.pendingEffects.operations?.filter((o) => o.result !== 'returned'),
    });
  for (let hold = s.quarantine; hold; hold = hold.previous) journals.push(hold.journal);
  for (const journal of journals) {
    for (const op of journal?.operations || []) {
      if (op.isolated || op.inspection) continue;
      // A previously returned local tab creation is not a replay of a
      // click, navigation or script. Never forgive a missing or failed result.
      if (localScope === 'open' && op.tool === e.toolName && op.fingerprint && op.result === 'returned')
        continue;
      if (
        op.fingerprint === guard.fingerprint ||
        (op.command && guard.command === op.command) ||
        op.subjects?.some((x) => guard.subjects.includes(x))
      )
        return blocked;
      // A newly opened tab can reuse a numeric ID from another browser
      // process. A different action there is not the previous click. Exact
      // identities, errors, missing results and explicit prohibitions still win.
      if (
        (localScope === 'fresh-page' || localScope?.session) &&
        op.result === 'returned' &&
        op.fingerprint &&
        op.resource
      )
        continue;
      if (
        localScope?.session &&
        op.result === 'error' &&
        op.session !== localScope.session &&
        op.tool === e.toolName &&
        op.resource === guard.resource &&
        op.fingerprint &&
        localScope.priorErrors?.has(op.fingerprint)
      )
        continue;
      // An observation may bypass an unknown same-tool fallback, never an
      // exact recorded replay. A tool's current annotations can change.
      if (
        !observation &&
        op.tool === e.toolName &&
        (!op.fingerprint ||
          (!['bash', 'powershell'].includes(op.tool) && (!op.resource || op.resource === guard.resource)))
      )
        return op.fingerprint ? blocked : unknown;
    }
    if (journal?.lostUncertain && !observation && !['write', 'edit'].includes(e.toolName)) return unknown;
  }
}
export function recoverable(s, ctx) {
  const j = s?.pendingEffects;
  if (!j?.opaque || s.design) return null;
  // The confined result was observed by this controller. It is durable even
  // after rotation or shutdown; don't reconstruct it from a transcript. Never
  // combine this fast path with a pending, opaque or unconfined operation.
  if (
    !j.lostUncertain &&
    j.operations?.every(
      (o) =>
        o.tool === 'bash' &&
        (o.isolated || (o.inspection && o.id)) &&
        ['returned', 'error'].includes(o.result),
    ) &&
    j.operations.some((o) => o.isolated && o.result === 'error')
  ) {
    const launcher = j.operations.some((o) => o.isolated && o.result === 'error' && o.launcherMissing);
    return {
      findings: [launcher ? 'browser launcher unavailable in isolation' : 'isolated offline test failed'],
      guard: [],
      files: [],
      launcher,
    };
  }
  try {
    const guard = new Set(),
      files = new Set();
    const findings = healingDecision(s, ctx.sessionManager?.getBranch?.(), ctx.cwd, guard, files);
    return findings ? { findings, guard: [...guard], files: [...files].slice(-8) } : null;
  } catch {
    return null;
  }
}
// Called only at a normal settlement, never to erase an intent on interruption.
// Errors and unreturned calls survive even a perfectly valid unrelated report.
export function settleOperations(s) {
  const j = s.pendingEffects;
  if (!j) return;
  const ops = j.operations || [];
  // A confined failure has no persistent effects. If the same confined
  // invocation already passed later this turn, don't discard the successful
  // report or spend another model turn investigating the earlier failure.
  const resolved = new Set(),
    failures = new Set();
  for (const op of ops.slice().reverse()) {
    if (op.tool !== 'bash' || op.iteration !== s.i || !op.isolated || !op.fingerprint) continue;
    if (op.result === 'returned') resolved.add(op.fingerprint);
    else if (op.result === 'error' && resolved.has(op.fingerprint)) failures.add(op);
  }
  if (failures.size) record(s, 'isolated-recheck', { ids: [...failures].map((o) => o.id) });
  // A completed bounded lookup (e.g. an unmatched ls glob) is not an
  // unknown effect. Keep the negative result in the ledger, never as proof.
  // Settle per operation: no sibling, previous turn or missing result inherits it.
  const lookups = ops.filter(
    (o) =>
      o.iteration === s.i &&
      o.tool === 'bash' &&
      o.inspection === true &&
      o.id &&
      o.fingerprint &&
      o.result === 'error',
  );
  if (lookups.length) {
    record(s, 'inspection-error', { ids: lookups.map((o) => o.id) });
    for (const op of lookups) failures.add(op);
  }
  if (
    j.opaque &&
    ops.length &&
    !j.lostUncertain &&
    ops.every((o) => o.result === 'returned' || failures.has(o))
  )
    j.opaque = false;
  // If a mixed operation failed, inspect file effects alongside the opaque call.
  if (!j.opaque && j.files?.length)
    j.paths = j.paths.filter((p) => j.files.some((o) => o.path === p && o.result !== 'returned'));
  if (!unresolved(s)) s.pendingEffects = null;
}
export function prepareRecovery(s, ctx, diagnostic) {
  const decision = recoverable(s, ctx);
  if (!decision) return;
  const { guard, files, findings } = decision;
  if (diagnostic && findings.length === 1 && findings[0] === 'isolated offline test failed')
    findings[0] += ': ' + diagnostic;
  s.doNotReplay = [...new Set([...(s.doNotReplay || []), ...guard])];
  const key = hash(JSON.stringify([s.workflow?.active, findings]));
  s.healAttempts = s.healKey === key ? (s.healAttempts || 0) + 1 : 1;
  s.healKey = key;
  s.pendingEffects.opaque = false;
  s.needsInspection = unresolved(s);
  s.baselineTurn = s.needsInspection;
  if (!s.needsInspection) s.pendingEffects = null;
  s.reportRepair = false;
  const approach = decision.launcher
    ? 'Do not rerun the launcher, install dependencies or bypass isolation. For a required browser check use a fresh scoped workspace new_page. Otherwise run only the current task’s direct check.'
    : 'Diagnose failed assertions, fix the cause and recheck offline.';
  s.next = `Recover ${s.workflow?.active || 'the unfinished goal'}. ${findings.join('; ')}. Inspect current state and saved evidence first. ${approach} Do not replay clicks. No failed attempt is proof. Previously inspected: ${JSON.stringify(files)}.`;
  record(s, 'diagnosed', { digest: key });
  if (s.healAttempts > 3)
    halt(
      s,
      'paused',
      'Four attempts without verified progress. Repeated verification failure: ' + findings.join('; '),
    );
  else
    ctx.ui.notify(
      'Continuing automatically: ' + findings.join('; ') + '. No task was marked passed.',
      'info',
    );
}
export function finishInspection(s, last, initialPaths) {
  const j = s.pendingEffects;
  s.inFlight = false;
  s.reportRepair = false;
  s.baselineTurn = false;
  if (j?.paths?.length) {
    s.needsInspection = true;
    s.inspectionStalls = j.paths.length < initialPaths ? 0 : (s.inspectionStalls || 0) + 1;
    s.next = 'Continue read-only recovery on ' + j.paths.join(', ');
    if (s.inspectionStalls >= 4)
      halt(s, 'paused', 'Recovery needs readable workspace files: ' + j.paths.join(', '));
    return;
  }
  s.inspectionStalls = 0;
  s.needsInspection = false;
  s.keepOnResume = false;
  if (j?.opaque && j.operations?.some((o) => o.result === 'error' && !o.inspection)) {
    const task = s.workflow?.active || 'goal';
    s.recoveryFailures = s.lastFailedTask === task ? (s.recoveryFailures || 0) + 1 : 1;
    s.lastFailedTask = task;
    if (s.recoveryFailures >= 4)
      halt(
        s,
        'paused',
        'Four attempts without verified progress. Repeated tool failures on ' +
          task +
          '. Uncertain actions remain guarded. Use a different check.',
      );
  }
  if (j?.opaque) {
    let finding = 'No usable inspection summary.';
    try {
      finding = clean(last, 'recovery finding').slice(0, 400);
    } catch {}
    // One hold per uncertain call. No receipt, report, resume or steer retires it.
    const uncertain = (j.operations || []).filter(
      (o) => !o.isolated && !o.inspection && (o.result !== 'returned' || s.interruptedOpaque),
    );
    if (j.lostUncertain || !j.operations?.length) uncertain.push(null);
    for (const op of uncertain) {
      const journal = { paths: [], opaque: true, operations: op ? [op] : [], lostUncertain: !op };
      s.quarantine = { journal, finding, ...(s.quarantine ? { previous: s.quarantine } : {}) };
      record(s, 'set-aside', { id: op?.id });
    }
    s.next = 'Continue from independent evidence. Prior action set aside, not verified: ' + finding;
  } else
    s.next =
      'Current files preserved, not verified. Inspect missing acceptance criteria; do not replay interrupted changes.';
  delete s.interruptedOpaque;
  s.pendingEffects = null;
}
