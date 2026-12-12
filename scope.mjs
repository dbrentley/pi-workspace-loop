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

const constraint =
  /\b(?:never|must not|cannot|can't|do not|don't|without|prohibit\w*|forbid\w*|not allowed|no |requires? (?:permission|approval)|only (?:use|allow)|keep|preserve|avoid|remain)\b/i;
const clauses = (v) =>
  String(v || '')
    .split(/(?<=[.!?;])\s+|\n(?=\S)/)
    .map((x) => x.trim())
    .filter(Boolean);
export function taskGoal(s, t) {
  const assigned = new Set(
    s.workflow.tasks
      .filter((v) => v !== t && v.operatorRevision)
      .flatMap((v) => [...clauses(v.outcome), ...clauses(s.goalAmendments?.[v.operatorRevision - 1])]),
  );
  const current = s.effectiveClauses || [
    s.originalGoal || s.goal,
    ...(s.goalAmendments || []),
    ...(s.clarifications || []),
  ];
  for (const note of (s.priorGoalNotes || []).flatMap(clauses)) assigned.add(note);
  // Old snapshots embedded earlier chat and amendments verbatim in s.goal.
  // Do not promote earlier conversation into new imperatives on each turn.
  const base = current.flatMap(clauses).filter((x) => !assigned.has(x) || constraint.test(x));
  const restrictions = [...(s.priorGoalNotes || []), ...(s.goalAmendments || []), ...(s.clarifications || [])]
    .flatMap(clauses)
    .filter((x) => constraint.test(x) && !s.effectiveClauses);
  return [...new Set([...base, ...restrictions])].join(' ');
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
