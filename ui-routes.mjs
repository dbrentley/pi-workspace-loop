// A browser UID belongs to one snapshot. Use the observed accessible role
// and name only to retire failed tactics, never to authorize or replay them.
import { hash, record } from './ledger.mjs';

// Route advice only. No clicks, guessed UIDs, automatic replay, or JS.
export function pointerRoute(turn) {
  if (!turn.browserTools?.length || turn.inspectFirst || turn.investigating) return;
  for (const [id, page] of turn.localPages || []) {
    if (!page.session || page.task !== turn.task || !page.view || !page.labels?.size) continue;
    const tool = page.namespace + 'click';
    if (!turn.browserTools.includes(tool)) continue;
    if (turn.tabs?.has(id))
      return `Chrome pointer input is available on page ${id}. Use loop_tabs with pageId ${id} and the current uid to click and check the updated snapshot in one call.`;
    return `Chrome pointer input is available on page ${id}. Inspect the latest snapshot, choose the intended button's actual uid, then call ${tool} directly or use one codemode call: return await tools.${tool}({"pageId":${id},"uid":"REPLACE_WITH_CURRENT_UID"}); Take another snapshot to confirm the change. Do not use shell or JavaScript evaluation.`;
  }
}
export const changeTarget =
  'This control failed to become interactable on repeated attempts. Do not reopen the page to retry that target. Inspect overlays, use a different visible equivalent or supported keyboard navigation, then check the result. Never assume the previous action succeeded.';

function labels(body, grant) {
  const found = new Map();
  grant.surfaces = new Set();
  for (const m of body.matchAll(/\buid=(\d+_\d+)\s+([a-zA-Z]+)\s+"((?:[^"\\\r\n]|\\.){1,160})"/g)) {
    const key = hash(JSON.stringify([grant.file, grant.version, m[2], m[3].trim()]));
    found.set(m[1], key);
    if (/^(?:canvas)$/i.test(m[2]) || /\b(?:canvas|pad|cell|tile|grid|board|drawing area)\b/i.test(m[3]))
      grant.surfaces.add(m[1]);
    if (found.size >= 2048) break;
  }
  // Repeated accessible names are ambiguous (e.g. a list of Edit buttons).
  const unique = new Set(),
    duplicates = new Set();
  for (const key of found.values()) {
    if (unique.has(key)) duplicates.add(key);
    unique.add(key);
  }
  for (const [uid, key] of found) if (duplicates.has(key)) found.delete(uid);
  return found;
}
export function clickRoute(turn, call) {
  if (call?.op !== 'click' || !turn.watch?.ui) return;
  const page = turn.localPages.get(call.args.pageId);
  return page?.labels?.get(call.args.uid);
}
export function exhausted(task, turn, key) {
  const history = task?.failedControls;
  return !!key && history?.revision === turn.version && history.keys.filter((k) => k === key).length >= 2;
}
export function noteClick(s, t, turn, e, call) {
  const key = turn.clicks?.get(e.toolCallId);
  if (!key || !t || call?.op !== 'click' || call.name !== e.toolName || turn.version !== (s.goalVersion || 0))
    return;
  turn.clicks.delete(e.toolCallId);
  const prior = t.failedControls?.revision === turn.version ? t.failedControls.keys : [];
  if (!e.isError) {
    if (prior.includes(key)) t.failedControls.keys = prior.filter((v) => v !== key);
    return;
  }
  if (
    !e.content?.some((x) =>
      /failed to interact with the element|did not become interactable|not clickable|timed?\s*out/i.test(
        x.text || '',
      ),
    )
  )
    return;
  t.failedControls = { revision: turn.version, keys: [...prior, key].slice(-24) };
  turn.watch.batch.failedControl = true;
  record(s, 'control-failed', { task: t.id, key, retired: exhausted(t, turn, key) });
}

// Within the same task/version, new tabs, generated selectors, timing headers
// and repeated title screens aren't new states. No raw page data on disk.
// A successful scoped action earns no credit by itself. Consume the first
// subsequent snapshot once, and ignore selector, numeric HUD and clock churn.
export function actionOnPage(grant, call, task, failed) {
  if (!grant?.session || !['click', 'press_key'].includes(call?.op)) return;
  const key = call.op === 'click' ? grant.labels?.get(call.args.uid) : call.args.key;
  delete grant.pendingStep;
  if (!failed && key && grant.view && grant.task === task)
    grant.pendingStep = {
      before: grant.view,
      action: hash(JSON.stringify([call.op, key])),
      task,
      mode: call.op === 'press_key' ? 'keyboard' : grant.surfaces?.has(call.args.uid) ? 'surface' : 'pointer',
    };
  delete grant.view;
}
export function observeUI(s, t, turn, r, call, grant) {
  if (!t || !turn.watch.ui || !grant?.version || turn.version !== (s.goalVersion || 0)) return;
  if (r.kind === 'browser' && call?.op === 'take_snapshot') {
    grant.labels = labels(r.body, grant);
    const view = hash(
      r.body
        .replace(/\buid=\d+_\d+/g, '')
        .replace(/\d+(?:[.,:]\d+)*/g, '#')
        .replace(/\s+/g, ' ')
        .trim(),
    );
    const step = grant.pendingStep;
    delete grant.pendingStep;
    grant.view = view;
    if (
      step &&
      grant.session &&
      step.task === t.id &&
      grant.task === t.id &&
      step.before !== view &&
      r.interacted
    ) {
      r.uiStep = { action: step.action, view, session: grant.session };
      (grant.modes ??= new Set()).add(step.mode);
    }
  }
  if (r.kind === 'browser' && grant.task === t.id && grant.modes?.size && r.interacted)
    r.modes = [...grant.modes];
  if (!['pixels', 'browser'].includes(r.kind)) return;
  const body = r.body
    .replace(/^Script completed\s+Wall time [\d.]+ seconds\s+Output:\s*/, '')
    .replace(/\buid=\d+_/g, 'uid=')
    .trim();
  const key = hash(grant.version + '\0' + body);
  const history =
    t.uiHistory?.revision === turn.version ? t.uiHistory : { revision: turn.version, states: [], debt: 0 };
  t.uiHistory = history;
  if (history.states.includes(key)) {
    turn.watch.batch.repeatedState = true;
    return;
  }
  history.states = [...history.states, key].slice(-32);
  if (r.uiStep || r.rows) turn.watch.batch.measured = true;
  if (s.goalLoop && r.uiStep) {
    const views = (history.views ??= []);
    const stamp = hash(grant.version + ' ' + r.uiStep.view);
    if (views.length < 64 && !views.includes(stamp)) {
      views.push(stamp);
      (turn.viewChanges ??= new Set()).add(stamp);
      turn.watch.batch.advanced = true;
    }
  }
}

// Carry only the cost of a demonstrably circular UI route. A successful
// new interaction/result or distinct capture earns a fresh route. No task
// budget, and a recovery/repair cannot consume the next attempt.
export function chargeRoute(s, turn) {
  const { batch, stats, ui } = turn.watch;
  if (!ui || s.reportRepair || turn.inspectFirst || turn.investigating) return;
  const t = s.workflow?.tasks.find((t) => t.id === turn.task);
  if (!t) return;
  if (t.uiHistory?.revision !== turn.version) t.uiHistory = { revision: turn.version, states: [], debt: 0 };
  const h = t.uiHistory;
  if (batch.measured || (batch.saved && !batch.repeatCapture)) h.debt = 0;
  else if (
    batch.failedControl ||
    batch.denied ||
    batch.repeatedState ||
    batch.repeatCapture ||
    batch.repeatCheck
  )
    h.debt = Math.min(9, h.debt + Math.max(1, Math.min(2, batch.tokens / 18000)));
  else return;
  if (h.debt >= 4) stats.pressure = Math.max(stats.pressure, Math.min(h.debt, 3 + stats.responses));
}
