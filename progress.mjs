// Investigation memory. Never consult this for permission,
// replay, coverage of a requirement, or the acceptance of a checkpoint.
import { hash, record } from './ledger.mjs';
import { localPath, invocation, testRunner } from './execution.mjs';
import { version } from './evidence.mjs';
import { chargeRoute, pointerRoute } from './ui-routes.mjs';

// Consecutive dispatches on the same task share bounded digests, not tool
// results. No older receipt, pressure fence or permission crosses this path.
export function watchWork(s, turn, previous) {
  const prior =
    turn.task && previous?.task === turn.task && previous.version === turn.version ? previous : null;
  const saved = turn.task && s.workflow?.tasks.find((t) => t.id === turn.task)?.recentMethods;
  const stats = {
    iteration: s.i,
    task: turn.task,
    responses: 0,
    calls: 0,
    reads: 0,
    overlap: 0,
    changes: 0,
    checks: 0,
    timeouts: 0,
    tokens: 0,
    // Carry at most one batch of debt; a cheap initial read to regain
    // orientation should not immediately put a new work order into focus.
    pressure: prior && !turn.inspectFirst && !s.reportRepair ? Math.min(2, prior.stats.pressure) : 0,
    mode: 'work',
  };
  s.activity = stats;
  turn.watch = {
    stats,
    task: turn.task,
    version: turn.version,
    lines: prior?.lines || new Set(),
    milestones: prior?.milestones || new Set(saved?.revision === turn.version ? saved?.keys : []),
    paths: new Map(),
    recent: [],
    refused: 0,
    total: 0,
    repeat: 0,
  };
  startBatch(turn);
}
export function startBatch(turn) {
  turn.watch.batch = { chars: 0, fresh: 0, response: false, closed: false, tokens: 0 };
}
export function response(turn, tokens = 0) {
  const { stats, batch } = turn.watch;
  batch.response = true;
  batch.tokens = tokens;
  stats.responses++;
  stats.tokens += tokens;
}

// Count returned nonempty line characters, not requested limits or receipts.
// Include the actual bytes: after a rewrite only unchanged passages overlap.
// A bounded FIFO of digests prevents long, productive research from retaining
// whole files. Eviction can forget repetition; it can never manufacture proof.
function novel(w, key) {
  if (w.lines.has(key)) return false;
  if (w.lines.size >= 65536) w.lines = new Set([...w.lines].slice(8192));
  w.lines.add(key);
  return true;
}
function observeRead(w, e, file) {
  const { stats, batch } = w;
  stats.reads++;
  const first = e.input?.offset ?? 1;
  const text = e.content
    ?.filter((x) => x.type === 'text')
    .map((x) => x.text)
    .join('\n');
  if (!text || !Number.isSafeInteger(first) || first < 1) return;
  const subject = file || hash(String(e.input?.path)); // external briefs: no persisted path
  const lines = text.split(/\r?\n/);
  const length = Math.min(
    lines.length,
    e.details?.truncation?.outputLines ?? lines.length,
    e.input?.limit ?? Infinity,
  );
  let count = 0;
  for (let i = 0; i < length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const key = hash(`${subject}\0${first + i}\0${line}`).slice(0, 24);
    count++;
    w.total += line.length;
    batch.chars += line.length;
    if (novel(w, key)) batch.fresh += line.length;
    else w.repeat += line.length;
  }
  if (count) stats.overlap = Math.round((100 * w.repeat) / w.total);
  if (count && file) {
    w.paths.delete(file);
    w.paths.set(file, [first, first + length - 1]);
    if (w.paths.size > 8) w.paths.delete(w.paths.keys().next().value);
  }
}
// Advisory only. Persist neither the operation nor its output, and never
// suppress a permitted call: even a repeated measurement can be necessary.
export function repeatedMethod(turn, kind, identity) {
  const w = turn.watch;
  const key = kind === 'changes' ? identity : hash(`${kind}\0${identity}`).slice(0, 24);
  const repeat = w.milestones.delete(key);
  if (w.milestones.size >= 2048) w.milestones.delete(w.milestones.values().next().value);
  w.milestones.add(key);
  if (repeat && kind !== 'changes') w.batch[kind] = true;
  return repeat;
}
function advance(turn, kind, key) {
  const w = turn.watch;
  if (repeatedMethod(turn, kind === 'checks' ? 'repeatCheck' : kind, key)) return;
  w.stats[kind]++;
  w.batch.advanced = true;
}
export function observeResult(s, turn, e, cwd, originalCommand, browser) {
  const w = turn.watch;
  const { toolName: name, input = {} } = e;
  w.stats.calls++;
  const file = localPath(input.path, cwd);
  if (e.isError || (e.details?.exitCode != null && e.details.exitCode !== 0)) {
    const error = e.content?.find((x) => x.type === 'text')?.text || '';
    if (
      e.details?.exitCode === 124 ||
      /timed?\s*out|timeout(?:error)?\b|\bEXIT=124\b|exited with code 124\b/i.test(error)
    ) {
      w.stats.timeouts++;
      w.timeout = true;
      record(s, 'check-timeout', { task: turn.task, count: w.stats.timeouts });
    }
    if (originalCommand && s.pendingEffects?.operations?.at(-1)?.launcherMissing)
      w.batch.launcherMissing = true;
    if (name === 'edit' && file && s.pendingEffects?.files?.findLast((op) => op.path === file)?.mismatch)
      w.staleEdit = file;
    return;
  }
  // Distinct observations can sustain a real interface journey. A new
  // selector generation, call ID, button click or search query cannot.
  if (
    ['ls', 'grep', 'find'].includes(name) ||
    ['take_snapshot', 'list_console_messages', 'wait_for'].includes(browser?.op)
  ) {
    const body = e.content
      ?.map((x) => x.text)
      .join('\n')
      .trim();
    if (body) {
      const output = browser
        ? body
            .replace(/^Script completed\s+Wall time [\d.]+ seconds\s+Output:\s*/, '')
            .replace(/\buid=\d+_/g, 'uid=')
            .replace(/\[Loop receipt [a-f0-9]+ from [^\n]+\]$/, '')
            .trim()
        : body;
      const fresh = novel(w, hash(`${browser?.op || name}\0${output}`));
      if (browser && fresh) w.batch.interfaceChange = true;
      w.batch.observed ||= fresh;
    }
    return;
  }
  if (name === 'read') {
    const image = e.content?.find((x) => x.type === 'image')?.data;
    if (image) w.batch.observed ||= novel(w, hash(image));
    return observeRead(w, e, file);
  }
  if (file && ['edit', 'write'].includes(name)) {
    const before = s.pendingEffects?.files?.findLast((op) => op.path === file)?.before;
    const after = version(file, cwd);
    if (before && before !== 'unknown' && after && before !== after) {
      (turn.changedVersions ??= new Set()).add(hash(file + '\0' + after));
      advance(turn, 'changes', `file:${file}:${after}`);
      if (w.batch.advanced)
        for (const key of w.milestones) if (!key.startsWith('file:')) w.milestones.delete(key);
      if (w.staleEdit === file) delete w.staleEdit;
    }
    return;
  }
  if (['bash', 'powershell'].includes(name)) {
    const cmd = originalCommand ?? input.command;
    const runs = invocation(cmd, cwd)?.runs;
    if (runs?.length) {
      for (const p of runs) {
        const v = version(p, cwd);
        if (v) advance(turn, 'checks', `run:${p}:${v}`);
      }
    } else if (testRunner(cmd)) advance(turn, 'checks', `runner:${cmd.split(/\s+/).slice(0, 2).join(' ')}`);
    if (w.batch.advanced) delete w.timeout;
  }
}

// Charge low-information batches, not project time or number of iterations.
// One tiny new range among many repeats cannot buy another entire session.
// A real change or new check clears pressure; new coverage pays it down.
export function finishBatch(s, turn) {
  const { batch, stats, recent } = turn.watch;
  if (batch.closed) return;
  batch.closed = true;
  if (
    !turn.batchSize ||
    turn.failure ||
    turn.proposal ||
    turn.cutout ||
    turn.version !== (s.goalVersion || 0)
  )
    return;
  if (batch.advanced) {
    recent.length = 0;
    turn.watch.refused = 0;
    stats.pressure = 0;
  } else {
    // A one-line novelty between two huge repeated batches must not erase
    // the debt. Look at both the batch and the recent volume of reading.
    recent.push(4 * batch.fresh - batch.chars);
    if (recent.length > 8) recent.shift();
    const useful = batch.chars ? batch.fresh >= batch.chars / 4 : batch.observed;
    const charge = Math.max(1, Math.min(3, batch.tokens / 16000));
    // Changing searches between refusals used to erase all pressure. A real
    // measurement or new file coverage can pay this debt; grep churn cannot.
    if (batch.denied) turn.watch.refused += charge;
    else if ((batch.fresh && useful) || batch.interfaceChange)
      turn.watch.refused = Math.max(0, turn.watch.refused - 2);
    if (!useful || batch.denied) stats.pressure += charge;
    else if (recent.reduce((a, b) => a + b, 0) >= 0)
      stats.pressure = Math.max(turn.watch.refused, stats.pressure - 2);
  }
  // After a refused UI route, fresh helper edits and searches alone can
  // never satisfy browser acceptance. Bound that detour, not real journeys.
  const w = turn.watch;
  if (w.ui) {
    if (batch.interfaceChange && !batch.repeatedState) {
      w.blind = 0;
      w.uiDenials = 0;
    } else {
      if (batch.denied || batch.repeatedState || batch.failedControl || batch.repeatCapture)
        w.uiDenials = (w.uiDenials || 0) + 1;
      if (w.uiDenials >= 2) {
        w.blind = (w.blind || 0) + Math.max(0.5, Math.min(1.5, batch.tokens / 24000));
        stats.pressure = Math.max(stats.pressure, w.blind);
      }
    }
  }
  chargeRoute(s, turn);
  // Expensive attempts at a UI acceptance check must eventually produce a
  // rendered observation. Do not let fresh helper files buy infinite turns.
  if (w.ui) {
    if (batch.measured || (batch.saved && !batch.repeatCapture)) w.offRouteTokens = 0;
    else if (w.uiDenials || w.offRouteTokens) w.offRouteTokens = (w.offRouteTokens || 0) + batch.tokens;
    if (w.offRouteTokens >= 160000)
      stats.pressure = Math.max(stats.pressure, Math.min(9, Math.floor(w.offRouteTokens / 40000)));
  }
  const mode = stats.pressure >= 9 ? 'yield' : stats.pressure >= 4 ? 'focus' : 'work';
  if (mode === stats.mode) return;
  stats.mode = mode;
  if (mode === 'work') return;
  if (mode === 'yield') turn.cutout = 'investigation';
  record(s, mode, { ...stats });
  return mode;
}
export function focusText(turn) {
  const { stats, paths } = turn.watch;
  const ranges = [...paths].map(([p, [a, b]]) => [p.slice(0, 160), a, b]);
  return `Change approach. ${stats.reads} reads, ${stats.overlap}% repeated text. Recent ranges (path, first, last; history only, not proof): ${JSON.stringify(ranges)}. Stop broad searches. Target one unmet condition with the smallest allowed check or correction. Use a separate read after shell calls; mixed batches are not proof.`;
}
export function guidance(s, turn) {
  if (!turn || turn.proposal || turn.version !== (s.goalVersion || 0)) return;
  const { stats, timeout, staleEdit, batch } = turn.watch;
  const hints = [];
  if (s.goalLoop && turn.task && !turn.inspectFirst && !turn.investigating) {
    const edits = s.goalLoop.changes
      ?.filter((v) => v.iteration === s.i && !s.forbiddenPaths?.includes(v.file))
      .slice(-3);
    if (edits?.length)
      hints.push(
        'File changes observed this turn (history, not proof): ' +
          JSON.stringify(edits.map((v) => [v.file, v.names])).slice(0, 550) +
          '. Include them in the whole-run summary.',
      );
  }
  if (s.goalLoop && turn.repeatedReads && !turn.inspectFirst && !turn.cutout)
    hints.push(
      'This read duplicates a current observation. Use the existing result or target only a missing range.',
    );
  if (
    turn.audit &&
    !turn.cutout &&
    turn.tabs &&
    turn.reviewViews?.length &&
    !turn.reviewVisited &&
    !turn.inputAttempted
  )
    hints.push(
      'Review available Chrome observations with loop_tabs {"evidence":true} alone, not stale screenshots.',
    );
  const route = pointerRoute(turn);
  if (route && !turn.inputAttempted && !turn.cutout) hints.push(route);
  if (batch.failedControl)
    hints.push(
      'The control did not respond. Changing the page ID or UID does not change this target. Inspect focus or overlays and switch controls.',
    );
  if (batch.repeatedState)
    hints.push(
      'Already observed that interface state. Continue on this tab toward a missing condition instead of restarting the journey.',
    );
  if (batch.saved)
    hints.push(
      'Actual screenshot saved at ' +
        JSON.stringify(batch.saved) +
        '. Read this image, not the requested extension.',
    );
  if (batch.repeatCapture)
    hints.push(
      'Duplicate screenshot bytes. Move to a different required state; do not rename or recapture the same frame.',
    );
  if (turn.schemaRepair) {
    const ids = turn.seen.slice(-12).map((r) => r.digest);
    hints.push(
      'Correct only loop_checkpoint using Pi’s validation error. No more work calls. ' +
        (turn.task
          ? 'Use result, summary, evidence (array of ID strings), and next for working. Omit sources and unsupported keys. Available IDs: ' +
            ids.join(', ')
          : 'Use only fields required by this stage.') +
        ' If no valid report is possible, end with a brief diagnosis.',
    );
  }
  if (turn.watch.blind && stats.mode === 'focus' && !turn.audit)
    hints.push(
      'No new UI observation since repeated refusals. Stop writing launchers. Use the scoped workspace tab, take_snapshot or take_screenshot now, or report the exact UI gap.',
    );
  if (batch.launcherMissing)
    hints.push(
      'The isolated check cannot see the browser launcher. Do not repeat it or alter isolation. For a required UI check, use the scoped Chrome new_page route; otherwise target the current non-UI check.',
    );
  if (batch.repeatLookup)
    hints.push(
      'Repeated lookup failed. Check the earlier test inputs or use a targeted built-in find. A failed lookup is not an unmet requirement by itself.',
    );
  if (batch.repeatDenial)
    hints.push(
      'This method was already refused. Follow the permitted alternative or submit current evidence. Do not wait for a restriction to disappear.',
    );
  if (batch.repeatCheck && !batch.advanced && turn.task && !turn.inspectFirst && !turn.investigating) {
    const current = turn.seen
      .filter((r) => r.kind === 'execution')
      .slice(-3)
      .map((r) => r.digest);
    hints.push(
      'Repeated check on unchanged script bytes. Do not rerun it to fix a report. ' +
        (current.length ? 'Execution IDs: ' + current.join(', ') + '. ' : '') +
        'Address only the remaining condition or submit the measured result.',
    );
  }
  if (timeout)
    hints.push(
      'A check timed out. No pass or known cleanup. Use a fresh, smaller check with a bounded wait; for browser work prefer a fresh local page and inspect the first failing step. Do not replay uncertain actions.',
    );
  if (staleEdit)
    hints.push('Patch mismatch. Read the current passage and make a targeted edit, not a replacement write.');
  if (stats.mode !== 'work') {
    const closing = stats.mode === 'yield';
    const restricted =
      turn.investigating || turn.inspectFirst || s.baselineTurn || s.design || s.reportRepair || !turn.task;
    hints.push(
      closing
        ? 'Investigation closed. No more workspace calls this dispatch.'
        : restricted
          ? 'Change approach. Respect this stage’s restrictions. Stop repeated inspection; cover only remaining gaps and report.'
          : focusText(turn),
    );
    if (!closing && !restricted) {
      const t = s.workflow?.tasks.find((v) => v.id === turn.task);
      hints.push(`Target: ${(t?.remaining || t?.acceptance || '').slice(0, 400)}`);
    }
    if (turn.native)
      hints.push(
        'Use loop_checkpoint alone for a supported result at this stage. ' +
          (turn.task ? 'For partial work use working with a measured finding and exact gap. ' : '') +
          'Do not invent evidence or a blocker.',
      );
    else hints.push('Respect the current stage and report format. Give only actual findings.');
    if (closing)
      hints.push('Without evidence, end with a short diagnosis so the controller can change strategy.');
  }
  return hints.join(' ');
}
