// Only operator input may change effective intent. Keep the unmodified request,
// amendments and retired checks for diagnosis, not as instructions to execute.
import { hash, record } from './ledger.mjs';
import { addRequirements, inferRequirements, localPath } from './verification.mjs';
import { reopenTasks } from './evidence.mjs';
import { clauses, instructions, newest, isQuestion, legacyQuestion } from './scope.mjs';

const key = (text) =>
  text
    .toLowerCase()
    .replace(/^(?:also|please)\s+/, '')
    .replace(/[.!?;]+$/, '')
    .trim();
const files = (text, cwd) =>
  [...text.matchAll(/[\w./-]+\.[a-zA-Z][\w-]{0,12}\b/g)].map((m) => localPath(m[0], cwd)).filter(Boolean);
const negative =
  /\b(?:cancel|drop|skip|remove the requirement|do not|don't|never|stop (?:running|creating|working on)|no longer)\b/i;
export function steerKind(note) {
  if (
    /^(?:please )?(?:(?:pause|stop)(?: the loop| this run)?[.!]?$|(?:pause|stop) (?:the loop|this run)\b|pause(?:[.,!;:]| (?:while|so|for now)\b))/i.test(
      note,
    )
  )
    return /^\s*(?:please )?stop/i.test(note) ? 'stop' : 'pause';
  if (isQuestion(note)) return 'question';
  if (/\bT[1-9]\d*\b/.test(note) && /\b(?:prioriti[sz]e|first|focus on|next)\b/i.test(note))
    return 'priority';
  if (
    /^(?:please )?(?:you (?:can|may)|i (?:authorize|approve|allow)|permission granted|allowed to)\b/i.test(
      note,
    )
  )
    return 'authority';
  if (
    /^(?:please )?(?:keep|preserve|maintain|only use|avoid|remain|stay|limit|without|make sure)\b/i.test(
      note,
    ) &&
    !negative.test(note)
  )
    return 'constraint';
  if (negative.test(note) || /\b(?:instead|replace|rather than)\b/i.test(note)) return 'correction';
  return 'objective';
}
function retire(f, ids) {
  const removed = new Set(ids);
  if (!removed.size) return;
  // Do not silently drop dependent outcomes. Revalidate them against the revision.
  reopenTasks(f, [...removed]);
  f.tasks = f.tasks.filter((t) => !removed.has(t.id));
  for (const t of f.tasks) t.dependsOn = t.dependsOn.filter((id) => !removed.has(id));
  f.retiredIds = [...new Set([...(f.retiredIds || []), ...removed])];
  f.active = f.tasks.find((t) => t.state === 'doing')?.id || null;
}
function addPriority(f, note, revision) {
  for (const t of f.tasks) if (t.state === 'doing') t.state = 'todo';
  let i = 1;
  const used = new Set([...(f.retiredIds || []), ...f.tasks.map((t) => t.id)]);
  while (used.has('T' + i)) i++;
  const id = 'T' + i;
  f.tasks.unshift({
    id,
    state: 'doing',
    operatorRevision: revision,
    outcome: note,
    requirement: note,
    acceptance:
      'Demonstrate the requested outcome from current direct evidence. Do not claim broader completion.',
    dependsOn: [],
    proof: [],
  });
  f.active = id;
  f.stage = 'execute';
}
function project(s, parts) {
  s.effectiveClauses = newest(parts);
  s.goal = 'Effective request (newest instruction wins on conflict):\n' + s.effectiveClauses.join('\n');
}
// Old controllers created a second action for a follow-up question. Retire
// only matching, generic, independent chat tasks; keep the whole history.
export function restoreIntent(s) {
  if (!s.originalGoal || !s.goalAmendments?.length) return;
  if (!s.effectiveClauses) project(s, instructions(s));
  const f = s.workflow;
  if (!f) return;
  const questions = f.tasks.filter(
    (t) => legacyQuestion(s, t) && !t.dependsOn.length && !f.tasks.some((x) => x.dependsOn.includes(t.id)),
  );
  if (questions.length && questions.length < f.tasks.length) {
    (f.history ??= []).push({ reason: 'operator question', tasks: structuredClone(questions) });
    for (const task of questions)
      record(s, 'question-archived', { task: task.id, revision: task.operatorRevision });
    retire(
      f,
      questions.map((t) => t.id),
    );
  }
}
export function amendGoal(s, note, cwd = process.cwd()) {
  restoreIntent(s);
  const kind = steerKind(note),
    f = s.workflow,
    before = instructions(s);
  if (!s.originalGoal) {
    s.originalGoal = s.goal;
    s.priorGoalNotes = [...(s.clarifications || [])];
  }
  s.goalVersion = (s.goalVersion || 0) + 1;
  const revision = s.goalVersion;
  (s.goalAmendments ??= []).push(note);
  (s.clarifications ??= []).push(note);
  s.reportRepair = false;
  s.stalls = 0;
  s.lastIntent = kind;
  record(s, 'goal', { version: revision, kind, digest: hash(note) });
  if (kind === 'question') {
    s.effectiveClauses = before;
    return kind;
  }
  if (f?.brief) delete f.brief; // A plan is advice, never an instruction to undo a revision.
  const parts = clauses(note),
    negatives = parts.filter((v) => negative.test(v));
  const banned = new Set(negatives.flatMap((v) => files(v, cwd)));
  const targeted = new Set(negatives.flatMap((v) => v.match(/\bT[1-9]\d*\b/g) || []));
  const topics = negatives
    .map((piece) =>
      key(piece)
        .replace(/^.*?\b(?:cancel|drop|skip|do not|don't|never|no longer)\s+(?:the |that |this )?/i, '')
        .replace(/\s+(?:task|requirement|check)$/i, ''),
    )
    .filter((v) => v.length > 3 && !['that', 'this', 'original', 'current'].includes(v));
  // A replacement names the old subject, not the newly requested one. Keep
  // unrelated tasks intact, and never inherit the old task's dependencies.
  const replaced =
    note.match(/\b(?:instead of|rather than)\s+([^.!?;]+(?:\.[a-zA-Z]+)?)/i)?.[1] ||
    note.match(/\breplace\s+(.+?)\s+with\b/i)?.[1];
  if (replaced) {
    for (const p of files(replaced, cwd)) banned.add(p);
    const old = key(replaced).replace(/^the /, '');
    if (old.length >= 3) topics.push(old);
  }
  const canceledText = (value) => topics.some((v) => key(value).includes(v));
  const active = f?.tasks.find((t) => t.id === f.active);
  const cancelActive =
    /\b(?:cancel|drop|skip|stop) (?:that|this|it|the (?:original|current))\b|\bwait instead\b/i.test(note);
  if (cancelActive && active) targeted.add(active.id);
  const matches = (v) => files(v, cwd).some((p) => banned.has(p));
  const hasConflict = (t) =>
    targeted.has(t.id) || matches([t.outcome, t.acceptance].join(' ')) || canceledText(t.outcome);
  const removed = (f?.tasks || []).filter(hasConflict);
  // Legacy tasks can contain the entire operator amendment. Keep independent
  // restrictions in place, including any paths that they protect.
  const actionClauses = (t) =>
    clauses(t.outcome).filter(
      (v) =>
        steerKind(v) !== 'constraint' &&
        !/^(?:please\s+)?(?:do not\b|don't\b|never\b|must not\b|no\s+|without\b)/i.test(v),
    );
  if (removed.length) {
    (f.history ??= []).push({ revision, reason: 'superseded', tasks: structuredClone(removed) });
    for (const t of removed)
      if (targeted.has(t.id)) for (const p of actionClauses(t).flatMap((v) => files(v, cwd))) banned.add(p);
    retire(
      f,
      removed.map((v) => v.id),
    );
  }
  const canceled = (s.requirements || []).filter((v) => banned.has(v.path));
  if (canceled.length) {
    (s.retiredRequirements ??= []).push(...canceled.map((v) => ({ ...v, revision })));
    s.requirements = s.requirements.filter((v) => !banned.has(v.path));
  }
  const superseded = new Set(removed.flatMap(actionClauses).map(key));
  const retained = before.filter((v) => !matches(v) && !canceledText(v) && !superseded.has(key(v)));
  // Keep independent obligations in a compound sentence (e.g. run A and B).
  for (const req of s.requirements || [])
    if (!retained.some((x) => files(x, cwd).includes(req.path))) retained.push(`${req.kind} ${req.path}.`);
  project(s, [...retained, ...parts]);
  s.next = `Apply operator revision ${revision}: ${note}`;
  s.scope = 'Requested goal only';
  s.criteria = 'Derive from request';
  s.plan = 'Follow the effective request and preserve unaffected work.';
  const fresh = inferRequirements(note).filter((v) => localPath(v.path, cwd));
  if (!s.design && !s.webOnly) addRequirements(s, fresh, cwd);
  const forbidden = new Set([...(s.forbiddenPaths || []), ...banned]);
  for (const v of fresh) forbidden.delete(localPath(v.path, cwd));
  for (const part of parts)
    if (!negative.test(part) && /\b(?:create|write|change|edit|update|run|execute)\b/i.test(part))
      for (const p of files(part, cwd)) if (!banned.has(p)) forbidden.delete(p);
  s.forbiddenPaths = [...forbidden];
  if (!f) return kind;
  f.outputs = f.outputs?.filter((v) => !banned.has(v.path));
  f.sources = f.sources.filter((x) => !banned.has(localPath(x.ref, cwd)));
  if (s.design || !['execute', 'audit'].includes(f.stage)) return kind;
  if (kind === 'priority') {
    const id = note.match(/\bT[1-9]\d*\b/)[0],
      target = f.tasks.find((t) => t.id === id);
    if (target?.state === 'todo') {
      if (active?.state === 'doing') active.state = 'todo';
      f.active = null;
      f.tasks = [target, ...f.tasks.filter((t) => t !== target)];
    }
    return kind;
  }
  if (kind === 'authority' || kind === 'constraint') return kind;
  const request = parts
    .filter((x) => !negative.test(x) && !/^wait instead/i.test(x))
    .join(' ')
    .replace(/\s+(?:instead of|rather than)\s+.+$/i, '')
    .replace(/^replace\s+.+?\s+with\s+/i, 'Use ');
  if (request) {
    addPriority(f, request, revision);
  } else if (!f.tasks.length) {
    f.stage = 'intake';
    f.route = null;
    f.reason = 'Reassess the remaining scope after cancellation; do not restore canceled work.';
  } else if (f.tasks.every((t) => t.state === 'verified')) f.stage = 'audit';
  return kind;
}
export function retireIsolatedHold(s) {
  let q = s?.quarantine;
  const keep = [];
  let changed = false;
  while (q) {
    const { previous, ...hold } = q;
    const j = hold.journal;
    // A mixed pre-2.0 hold is not one indivisible action. Archive bounded
    // results (including failed tests) as history, never as acceptance proof.
    const bounded = (j?.operations || []).filter(
      (o) =>
        ['returned', 'error'].includes(o.result) &&
        ((o.tool === 'bash' && o.isolated === true) || o.inspection === true),
    );
    if (bounded.length) {
      const uncertain = j.operations.filter((o) => !bounded.includes(o));
      (s.recoveryHistory ??= []).push({ ...hold, journal: { paths: [], operations: bounded } });
      if (uncertain.length || j.paths?.length || j.review || j.lostUncertain || j.files?.length)
        keep.push({ ...hold, journal: { ...j, operations: uncertain } });
      record(s, 'bounded-history', { count: bounded.length });
      changed = true;
    } else keep.push(hold);
    q = previous;
  }
  if (!changed) return false;
  delete s.quarantine;
  for (const hold of keep.reverse())
    s.quarantine = { ...hold, ...(s.quarantine ? { previous: s.quarantine } : {}) };
  return true;
}
