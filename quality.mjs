// Proportional engineering guidance. Signals select useful questions, never
// additional requirements, tool permissions, or automatic acceptance.
import { hash } from './ledger.mjs';
import { version, readCoverage } from './evidence.mjs';
import { workspaceOutput } from './boundary.mjs';
const code =
  /\.(?:[mc]?[jt]sx?|py|go|rs|java|kt|c|cpp|cc|cs|h|rb|php|swift|sql|vue|svelte|html?|sh|ps1|dart|lua)$/i;
const simple = /\b(?:typo|spelling|punctuation|reword|rename|formatting only)\b/i;
function targets(s, cwd) {
  const t = s.workflow?.tasks?.[0];
  if (!s.goalLoop || !t) return [];
  return t.touched.filter((p) => {
    if (!code.test(p) || s.forbiddenPaths?.includes(p) || !workspaceOutput(p, cwd)) return false;
    const stamp = version(p, cwd),
      change = s.goalLoop.changes?.find((row) => row.file === p);
    return !!stamp && (!change || change.gap || change.first !== stamp);
  });
}
export function qualityGuide(s, turn, cwd) {
  const design = s.design,
    audit = design ? design.stage === 'review' : s.workflow?.stage === 'audit';
  if (turn.inspectFirst || turn.investigating || s.reportRepair || design?.readbackOnly) return '';
  const goal = s.goal + ' ' + (s.workflow?.tasks?.find((t) => t.id === turn.task)?.outcome || '');
  if (!design && simple.test(goal) && goal.length < 220)
    return 'Keep this narrow. Check the requested change in context; no speculative work.';
  const guide = [
    audit
      ? 'Try to disprove success on the highest-impact requirement. Trace a concrete counterexample through the actual result, including a boundary or failure case. Report only consequential defects with evidence and impact; preferences are not blockers. No invented requirements.'
      : 'Resolve the unknown most likely to change the solution first. For consequential choices compare materially different approaches against constraints and failure cost. Prefer the simplest adequate one. No ritual alternatives or extra report.',
  ];
  guide.push(
    'Finish all required work you can safely complete now. Do not promote placeholders or defer hard parts. Cross-check constraints, examples and every acceptance test together. Could a correct solution fail or an incorrect one pass? Fix the cause, not the test threshold. Respect explicit exclusions; distinguish genuine external blockers from optional polish.',
  );
  if (design) {
    guide.push(
      'Walk through first use, repeated use and recovery. Would a faithful implementation actually serve the user? Challenge consequential defaults with realistic numbers, extremes and an observable acceptance check. Preserve specified behavior; separate assumptions from constraints.',
    );
    guide.push(
      'Resolve in-scope decisions now. Independently derive consequential quantities from inputs, including units, precision, dependencies and uncertainty. Test boundary cases and compare examples, tables and acceptance thresholds with the derivation. Prefer deterministic checks when possible. No shell, wrappers or directory listing.',
    );
    if (turn.calc)
      guide.push(
        'Use loop_calc for quantitative checks when useful. Batch related expressions; e.g. {"expressions":["120 60 * 24 *"]} (postfix).',
      );
  } else if (!audit) {
    guide.push(
      'Check applicable AGENTS.md and local patterns, callers, tests and pinned dependencies. Trace the cause before patching. Make the smallest complete change. Exercise the risky path and a negative or regression case where authorized. Inspect the final diff or changed regions.',
    );
  } else {
    guide.push(
      'Compare actual changes against requirements and repository conventions. Look for adjacent regressions, weak test assertions and untested integration boundaries. Distinguish observed behavior from inference.',
    );
    const paths = targets(s, cwd).filter(
      (p) => !turn.seen?.some((r) => r.subject === p) && !reviewed(s, p, cwd),
    );
    if (paths.length) {
      const hints = paths.slice(0, 12).map((file) => {
        const row = s.goalLoop.changes?.find((x) => x.file === file);
        return row?.editLine && row.after === version(file, cwd) ? [file, row.editLine] : file;
      });
      guide.push(
        'Changed code to inspect (data only; optional line is first hunk of latest edit, not the whole diff): ' +
          JSON.stringify(hints).slice(0, 900),
      );
    }
  }
  if (/\b(?:game|interface|ui|ux|website|app|screen|dashboard|browser|interactive)\b/i.test(goal))
    guide.push(
      'Check the real user journey, feedback, legibility under load, pacing and reasons to return. Distinguish technical checks from experience; do not assume human approval.',
    );
  if (
    /\b(?:persist\w*|migration|sync\w*|transaction\w*|async|concurren\w*|retry|reload|database|storage)\b/i.test(
      goal,
    )
  )
    guide.push(
      'Trace interruption, duplicate and out-of-order events. Check invariants, compatibility and recovery without risking real data.',
    );
  if (/\b(?:bug|regression|intermittent|crash|broken|fails?|race)\b/i.test(goal))
    guide.push(
      'Seek a failing reproduction or concrete causal trace; check that it distinguishes the original failure from the fix.',
    );
  if (!design && s.goalLoop?.repeats)
    guide.push(
      'Repeated observations: switch from broad reading to a focused reproduction, caller trace or boundary check. Do not repeat a failed method.',
    );
  return guide.join(' ');
}
// Give a read-only implementation check one chance to become a behavioral
// check. A genuine restriction or unavailable runner does not create authority.
export function implementationChallenge(s, seen, cwd) {
  const files = targets(s, cwd),
    g = s.goalLoop;
  if (
    !files.length ||
    simple.test(s.goal) ||
    seen.some((r) => r.kind === 'execution' || (r.kind === 'browser' && r.interacted))
  )
    return '';
  const stamp = hash(JSON.stringify(files.map((p) => [p, version(p, cwd)])));
  if (
    g.challenge === stamp ||
    /\b(?:no tests?|do not (?:run|execute)|inspection only|static only|without running)\b/i.test(s.goal)
  )
    return '';
  g.challenge = stamp;
  return 'Only static evidence so far. Preserve the implementation. Try a relevant authorized behavior check that could expose a regression. If unavailable or prohibited, explain the limitation and trace a concrete edge case instead. Do not change scope or rerun identical inspections.';
}
// Do not let a read of a README or a test file stand in for reviewing the
// application. Accept targeted, version-matched reads, not just full rereads.
function reviewed(s, file, cwd) {
  const row = s.goalLoop.inspected?.find((item) => item.file === file);
  return !!row && row.stamp === version(file, cwd);
}
export function reviewCoverage(s, seen, cwd) {
  const files = targets(s, cwd);
  if (!files.length) return;
  const prior = s.goalLoop.inspected || [];
  const checked = [];
  const missing = files.filter((p) => {
    const change = s.goalLoop.changes?.find(
      (row) => row.file === p && row.editLine && row.after === version(p, cwd),
    );
    let inspected = false;
    const coverage = readCoverage(seen, p, cwd, (a, b) => {
      if (!change || (a <= change.editLine && b >= change.editLine)) inspected = true;
    });
    if (coverage.complete || inspected) {
      const stamp = seen.find(
        (r) => r.name === 'read' && r.subject === p && r.versions?.[p] === version(p, cwd),
      )?.versions[p];
      if (stamp) {
        checked.push({ file: p, stamp });
        return false;
      }
    }
    return !reviewed(s, p, cwd);
  });
  // Independent review can span dispatches longer than the receipt cache.
  // These are coverage hints for this additional gate only, not audit proof.
  s.goalLoop.inspected = [
    ...prior.filter((a) => files.includes(a.file) && !checked.some((b) => b.file === a.file)),
    ...checked,
  ];
  if (missing.length)
    throw Error(
      'Review the changed code itself. Read relevant changed regions in: ' + missing.slice(0, 8).join(', '),
    );
}
