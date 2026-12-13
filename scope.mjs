// Scope is a projection of the current dispatch, never a rewrite of operator
// intent. The full effective request remains authoritative at intake and audit.
export function offlineTask(s) {
  const f = s?.workflow;
  if (s?.design || s?.webOnly || f?.stage !== 'execute') return;
  const t = f.tasks.find((x) => x.id === f.active && x.state === 'doing');
  if (!t) return;
  if (t.offline === true) return t;
  const check = t.acceptance || '';
  if (
    !/\boffline\b|\b(?:deterministic|mocked|simulated) (?:\w+ )?fixture\b|\bsimulated[- ]clock soak\b/i.test(
      check,
    )
  )
    return;
  // An offline fixture in a mixed goal is not authority to operate its live peer.
  // Do not narrow a check that itself explicitly needs both environments.
  const positive = check.replace(/\b(?:do not|don't|never|without|no|not|optional)\b[^.;]*/gi, '');
  if (
    /\b(?:live|online|production (?:server|service|system))\b/i.test(positive) ||
    /\b(?:not|never) (?:run |test )?offline\b/i.test(check) ||
    t.criteria?.some((c) => c.kind === 'source' || c.url)
  )
    return;
  return t;
}

// Do not turn 'first check ... so there is no duplicate' or 'start ...
// without ...' on a different task into a global imperative.
const constraint =
  /^(?:(?:please|also|but|and)\s+)*(?:never|must not|cannot|can't|do not|don't|without|prohibit\w*|forbid\w*|not allowed|no |only (?:use|allow)|keep|preserve|avoid|remain)\b|\b(?:requires? (?:permission|approval)|is forbidden|is not allowed|must not)\b/i;
// Repeated constraints take their LAST position. Set([...]) in chronological
// order would turn a later revocation into a superseded earlier instruction.
export const newest = (items) => [...new Set([...items].reverse())].reverse();
const status =
  /^(?:where are we|what(?:'s| is) (?:the )?(?:progress|status|left)|how (?:far|much|is)|why (?:is|are|has|did)|is (?:it|the|this)|are (?:we|you)|status\b|(?:what|where|when|how|why|who|which|did you|can you tell me)\b)/i;
export const isQuestion = (note) => status.test(note) && /\?$/.test(note);
export const legacyQuestion = (s, t) =>
  t.operatorRevision &&
  t.outcome === s.goalAmendments?.[t.operatorRevision - 1] &&
  isQuestion(t.outcome) &&
  /^Verify the requested change with actual evidence;/.test(t.acceptance);
export const clauses = (v) =>
  String(v || '')
    .split(
      /(?<=[.!?;])\s+|\n(?=\S)|\s+(?:but|and)\s+(?=(?:do not|never|keep|preserve|avoid)\b)|\s+and\s+(?=(?:read|run|create|write|implement|inspect|test)\b)/i,
    )
    .map((x) => x.trim())
    .filter(Boolean);
// Legacy goal strings include copied conversation. The original request,
// earlier constraints and ordered operator revisions are the source of truth.
export function instructions(s) {
  if (s.effectiveClauses) return s.effectiveClauses;
  const revisions = s.goalAmendments || [];
  const notes = s.priorGoalNotes ?? (s.clarifications || []).filter((n) => !revisions.includes(n));
  const context = notes.filter((n) => !isQuestion(n)).flatMap(clauses);
  return newest([
    ...clauses(s.originalGoal || s.goal),
    ...context.filter((n) => !s.originalGoal || constraint.test(n)),
    ...revisions.filter((n) => !isQuestion(n)).flatMap(clauses),
  ]);
}
export function taskGoal(s, t) {
  const assigned = new Set(
    s.workflow.tasks
      .filter((v) => v !== t && v.operatorRevision)
      .flatMap((v) => [...clauses(v.outcome), ...clauses(s.goalAmendments?.[v.operatorRevision - 1])]),
  );
  return instructions(s)
    .filter((x) => !assigned.has(x) || constraint.test(x))
    .join(' ');
}

// A named, operator-maintained progress record may also have been inspected
// during intake. Recognize the instruction, not any particular file name.
// Explicit --from inputs, referenced specifications and ambiguous cases stay pinned.
export function trackingSource(s, src) {
  if (src.kind !== 'file' || src.explicit || !/\.(?:md|rst|adoc)$/i.test(src.ref)) return false;
  const name = src.ref.replace(/^@|^\.\//, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const file = '(?:["\'`@])?(?:\\.\\/)?' + name + '(?:["\'`])?(?![\\w/-])';
  const text = (s.effectiveClauses || [s.originalGoal || s.goal, ...(s.goalAmendments || [])])
    .join('\n')
    .replace(/\s+/g, ' ');
  const maintain = new RegExp(
    '\\b(?:keep|maintain) (?:the )?' + file + ' (?:current|updated|up[- ]to[- ]date|in sync)\\b',
    'i',
  );
  if (!maintain.test(text)) return false;
  if (
    new RegExp('\\bread ' + file + ' (?:and |then )?(?:implement|build|as (?:the )?requirements)', 'i').test(
      text,
    )
  )
    return false;
  const authoritative = new RegExp(
    '\\b(?:follow|implement|according to|based on|per|from|using|use|requirements? (?:in|of)|spec(?:ification)? (?:in|of)) (?:the )?' +
      file +
      '|' +
      file +
      ' (?:as (?:the |a )?(?:spec|brief|requirements|source of truth)|defines|governs|is authoritative)',
    'i',
  );
  return !authoritative.test(text);
}
