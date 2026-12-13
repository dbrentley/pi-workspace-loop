// The board, not the wording of an agent's proposed operator action, determines
// which work can proceed. Rechecks must also respect the full dependency chain.
import { record } from './ledger.mjs';

export function satisfied(f, t) {
  const seen = new Set();
  function verified(id) {
    if (seen.has(id)) return true;
    const parent = f.tasks.find((v) => v.id === id);
    if (parent?.state !== 'verified') return false;
    seen.add(id);
    return parent.dependsOn.every(verified);
  }
  return t.dependsOn.every(verified);
}
export const ready = (f, t) => ['todo', 'recheck'].includes(t.state) && satisfied(f, t);

// Do not front-load migration checks ahead of independent unfinished work.
export function nextTask(f) {
  return (
    f.tasks.find((t) => t.state === 'doing' && t.id === f.active && satisfied(f, t)) ||
    f.tasks.find((t) => !t.recheck && ready(f, t)) ||
    f.tasks.find((t) => ready(f, t))
  );
}

const protectedInput =
  /permission|sensitive input|private|credential|password|secret|approval|forbidden|not authorized|missing file observed|missing-file claim|access denied/i;
const workaround =
  /\b(?:stop|pause|exit|leave|restart|quit) (?:the |this )?(?:pi |workspace )?loop\b|\b(?:normal|non-loop|outside (?:the )?loop) (?:pi )?session\b|\/loop (?:stop|pause|resume)\b/i;
const terms = (text) =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\d]{4,}/gu) || []).filter(
      (word) =>
        !/^(?:from|this|that|with|need|before|after|must|should|would|please|have|check|verify|task|work|user|input|only|cannot|continue|provide|start|actual|when|otherwise|required)$/.test(
          word,
        ),
    ),
  );
const description = (t) => [t.outcome, t.acceptance, t.requirement, t.remaining].join(' ');

export function foreignBlocker(f, t, msg, kind) {
  if (['permission', 'sensitive-input'].includes(kind) || protectedInput.test(msg)) return false;
  if (workaround.test(msg)) return true;
  const mine = terms(description(t));
  const words = [...terms(msg)];
  const elsewhere = f.tasks.filter((x) => x !== t && !t.dependsOn.includes(x.id));
  if (elsewhere.some((x) => new RegExp('\\b' + x.id + '\\b').test(msg))) return true;
  if (
    /\boffline\b/i.test(t.acceptance) &&
    /\b(?:live|logged.in|online)\b/i.test(msg) &&
    !/\b(?:live|online)\b/i.test(t.acceptance.replace(/(?:do not|without|no)\b[^.;]*/gi, ''))
  )
    return true;
  if (words.some((w) => mine.has(w))) return false;
  return elsewhere.some((x) => {
    const other = terms(description(x));
    return words.filter((w) => other.has(w)).length >= 2;
  });
}
export function localStep(t) {
  return `Continue ${t.id} only: ${t.remaining || t.acceptance}. Inspect existing work first. Do not act on another task or expand access.`;
}

// Rank eligible roots by transitive impact, counting a diamond descendant once.
export function blockedRoots(f) {
  const children = new Map(f.tasks.map((t) => [t.id, []]));
  for (const t of f.tasks) for (const id of t.dependsOn) children.get(id)?.push(t);
  return f.tasks
    .filter((t) => t.state === 'blocked' && satisfied(f, t))
    .map((task) => {
      const descendants = new Set(children.get(task.id));
      for (const t of descendants) for (const x of children.get(t.id)) descendants.add(x);
      return { task, count: [...descendants].filter((t) => t.state !== 'verified').length };
    })
    .sort((a, b) => b.count - a.count);
}
export function rootMessage({ task, count }) {
  const reason =
    workaround.test(task.blocker) && !protectedInput.test(task.blocker)
      ? 'Recheck the task against its own acceptance condition: ' + (task.remaining || task.acceptance)
      : task.blocker || task.acceptance;
  return `${task.id} (${count} downstream task${count === 1 ? '' : 's'} waiting): ${reason}`;
}
// On a new attempt retain findings as history, never as the new work order.
// This concerns controller exhaustion, not a pause or a missing human input.
export function resetAttempt(s, task, reason, deferred = false) {
  if (
    !/^(?:Four attempts without verified progress|Workflow needs attention|Controller stopped repeated )/.test(
      reason,
    )
  )
    return;
  task.previousAttempt = { iteration: s.i, finding: task.lastFinding, remaining: task.remaining };
  delete task.remaining;
  delete task.lastFinding;
  delete task.detours;
  delete task.investigations;
  if (deferred) return;
  s.reportRepair = false;
  s.next = `Recheck ${task.id} against its current acceptance only. Discard the failed method. Use the smallest current check, not a rebuild.`;
}
export function retryRoot(s, resume = false, note = '') {
  const f = s.workflow;
  const roots = blockedRoots(f);
  const named = note.match(/\bT[1-9]\d*\b/)?.[0];
  const target = roots.find(({ task }) => task.id === named);
  if (!target && f.tasks.some((t) => ready(f, t) || (t.state === 'doing' && satisfied(f, t)))) return false;
  const pick = resume
    ? target || roots[0]
    : roots.find(({ task: t }) => {
        if (t.reassessed || protectedInput.test(t.blocker)) return false;
        return (
          !t.blocker ||
          foreignBlocker(f, t, t.blocker) ||
          /^(?:Workflow needs attention|Four attempts without verified progress)/.test(t.blocker) ||
          /^User input needed \(agent report\): (?:none|continue the task|cannot continue|blocked|not sure)[.!]?$/i.test(
            t.blocker,
          )
        );
      });
  if (!pick) return false;
  const { task, count } = pick;
  resetAttempt(s, task, task.blocker);
  task.state = 'todo';
  task.reassessed = true;
  if (resume) {
    delete task.detours;
    delete task.investigations;
    if (task.identityGap) task.identityGap.attempt = 0;
  }
  delete task.blocker;
  s.stalls = 0;
  s.reportRepair = false;
  s.next = localStep(task);
  record(s, 'reassess', { task: task.id, downstream: count, resume });
  return true;
}
