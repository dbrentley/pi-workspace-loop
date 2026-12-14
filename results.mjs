// Display only controller-accepted results. Never turn a model-proposed filename into an evidence link.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { current } from './evidence.mjs';
import { legacyQuestion } from './scope.mjs';
import { unsupportedStatus } from './workload.mjs';
import { nextTask, blockedRoots, rootMessage } from './scheduling.mjs';
import { profileLine } from './workload.mjs';
const line = (s) =>
  String(s || '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
export function usageLine(usage) {
  if (!usage) return '';
  const format = (n) => n.toLocaleString('en-US');
  const total =
    usage.totalTokens ||
    (usage.input || 0) + (usage.output || 0) + (usage.cacheRead || 0) + (usage.cacheWrite || 0);
  return total
    ? `${format(total)} tokens reported by Pi${usage.cacheRead ? ` (${format(usage.cacheRead)} cached input)` : ''}`
    : '';
}
export function activityLine(s) {
  const a = s?.activity;
  if (!a || a.iteration !== s.i || !a.responses || s.phase === 'complete') return '';
  const n = (k, label) => `${k} ${label}${k === 1 ? '' : 's'}`;
  const live = s.phase === 'active' && s.inFlight;
  const items = [
    n(a.responses, 'response'),
    n(a.reads, 'read') + ` (${a.overlap}% repeated text)`,
    n(a.changes, 'change'),
    n(a.checks, 'new check'),
    a.timeouts && n(a.timeouts, 'timeout'),
    a.tokens && `${a.tokens.toLocaleString('en-US')} tokens this dispatch`,
  ];
  return `${live ? 'Live' : 'Last dispatch'} ${a.task || ''} [${a.mode}]: ${items.filter(Boolean).join(', ')}.`;
}
function link(p, cwd) {
  if (p.path && !path.isAbsolute(p.path)) {
    const resolved = path.resolve(cwd, p.path),
      rel = path.relative(cwd, resolved);
    if (rel && !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
      return pathToFileURL(resolved).href;
  }
  if (p.url) {
    try {
      const u = new URL(p.url);
      if (u.protocol === 'https:' && !u.username && !u.password) return u.href;
    } catch {}
  }
}
export function proofCard(title, summary, proof, cwd) {
  const sources = [...new Set((proof || []).map((p) => link(p, cwd)).filter(Boolean))];
  const receipts = [...new Set((proof || []).map((p) => p.tool + ':' + p.id))];
  return [
    title,
    line(summary),
    ...sources.map((v) => 'Evidence: ' + v),
    ...(receipts.length ? ['Receipts: ' + receipts.join(', ')] : []),
  ]
    .filter(Boolean)
    .join('\n');
}
export function taskCard(t, cwd) {
  const changed = [
    ...new Set(
      (t.proof || [])
        .filter((p) => p.citation && !current({ versions: { [p.path]: p.citation } }, cwd))
        .map((p) => p.path),
    ),
  ];
  return (
    proofCard('Verified ' + t.id + ' — ' + line(t.outcome), t.summary || t.proof?.[0]?.note, t.proof, cwd) +
    (changed.length ? '\nChanged citations — recheck at final audit: ' + changed.join(', ') : '') +
    (t.usage ? '\n' + usageLine(t.usage) : '')
  );
}
export function nextLabel(s) {
  const f = s.workflow;
  if (s.phase === 'complete') return 'None — goal complete.';
  if (f?.stage === 'audit') return 'Final audit against the original request.';
  const t = f && nextTask(f);
  if (t) return t.id + (t.recheck ? ' — Recheck: ' : ' — ') + line(t.outcome);
  const root = f?.stage === 'execute' && blockedRoots(f)[0];
  return line(root ? rootMessage(root) : s.next);
}
function unsupported(s, t) {
  return legacyQuestion(s, t) || unsupportedStatus(s, t);
}
function historical(s, cwd) {
  if (s.workflow?.tasks.some((t) => unsupported(s, t))) return true;
  return [...(s.finalResult?.proof || []), ...(s.workflow?.tasks || []).flatMap((t) => t.proof || [])].some(
    (p) => !current(p, cwd),
  );
}
export function goalCard(s, cwd) {
  const tasks = (s.workflow?.tasks || []).filter((t) => t.state === 'verified' && !unsupported(s, t));
  const proof = [...(s.finalResult?.proof || s.evidence || []), ...tasks.flatMap((t) => t.proof || [])];
  return (
    proofCard(
      (historical(s, cwd) ? 'Historical completion — evidence changed: ' : 'complete: ') + line(s.goal),
      s.finalResult?.summary || s.actions.at(-1),
      proof,
      cwd,
    ) +
    (tasks.length && !s.goalLoop ? '\nVerified tasks: ' + tasks.length : '') +
    (s.usage ? '\nRun: ' + usageLine(s.usage) : '')
  );
}
export function resultsText(s, cwd) {
  if (!s) return 'No workspace loop.';
  if (s.goalLoop) {
    if (s.phase === 'complete') return goalCard(s, cwd);
    return [
      s.phase + ': ' + s.goal,
      activityLine(s),
      ...s.goalLoop.notes,
      proofCard(
        'Observations (not goal completion)',
        '',
        s.workflow.tasks[0].proof.length ? s.workflow.tasks[0].proof : s.evidence,
        cwd,
      ),
      s.reason,
      'Next: ' + s.next,
    ]
      .filter(Boolean)
      .join('\n');
  }
  const cards = (s.workflow?.tasks || [])
    .filter((t) => t.state === 'verified')
    .map((t) =>
      unsupported(s, t)
        ? proofCard('Historical — status only, not verified: ' + t.id, t.summary, t.proof, cwd)
        : t.proof?.some((p) => !current(p, cwd))
          ? proofCard('Historical — evidence changed for ' + t.id, t.summary, t.proof, cwd)
          : taskCard(t, cwd),
    );
  const f = s.workflow;
  const history = [...(f?.history || []), ...(f?.previousBoard?.length ? [{ tasks: f.previousBoard }] : [])];
  const prior = new Set();
  for (const b of history)
    for (const t of b.tasks || [])
      if (t.state === 'verified')
        prior.add(
          proofCard(
            'Historical — previously verified ' + t.id + ' (not current): ' + line(t.outcome),
            t.summary,
            t.proof,
            cwd,
          ),
        );
      else if (b.reason === 'superseded' && t.state === 'blocked' && t.identityGap)
        prior.add(
          `Withdrawn ${t.id} (not verified): ${line(t.outcome)}` +
            (t.blockedObservations?.length
              ? ' Inconclusive receipts: ' + t.blockedObservations.join(', ')
              : ''),
        );
  for (const t of f?.tasks || [])
    if (t.state !== 'verified' && t.previous)
      prior.add(proofCard('Historical — recheck ' + t.id, t.previous.summary, t.previous.proof, cwd));
  const title =
    s.phase === 'complete'
      ? (historical(s, cwd) ? 'Historical completion — evidence changed: ' : 'complete: ') + line(s.goal)
      : 'Results so far — ' + s.phase;
  const unfinished = (f?.tasks || [])
    .filter(
      (t) =>
        t.state !== 'verified' &&
        (t.usage || t.blockedObservations?.length || t.profileReadings || t.browserProgress),
    )
    .map((t) =>
      [
        `${t.id} (${t.state})${t.usage ? ': ' + usageLine(t.usage) : ''}`,
        profileLine(t, s.goalVersion || 0),
        t.state === 'blocked' && t.identityGap?.revision === (s.goalVersion || 0) && t.identityGap.detail,
        t.browserProgress?.revision === (s.goalVersion || 0) &&
          'Partial browser checks (not verification): ' +
            t.browserProgress.steps.map((x) => `${x.kind} [${x.id}]`).join(', '),
        t.state === 'blocked' &&
          t.blockedObservations?.length &&
          'Inconclusive observations: ' + t.blockedObservations.join(', '),
      ]
        .filter(Boolean)
        .join('\n'),
    );
  const decisions = (s.decisions || [])
    .slice(-8)
    .map((d) => `${d.task} · revision ${d.revision} · ${d.kind}: ${line(d.description)}`);
  const final =
    s.phase === 'complete'
      ? proofCard(
          'Final result',
          s.finalResult?.summary || s.actions?.at(-1),
          s.finalResult?.proof || s.evidence,
          cwd,
        )
      : '';
  return [
    title,
    activityLine(s),
    final,
    ...cards,
    unfinished.join('\n'),
    usageLine(s.usage) && 'Run: ' + usageLine(s.usage),
    decisions.length ? 'Decisions (not evidence):\n' + decisions.join('\n') : '',
    ...prior,
    ...(!final && !cards.length && !prior.size ? ['No task has passed its acceptance check yet.'] : []),
    s.quarantine ? 'Unconfirmed actions set aside (not counted as proof). See /loop history.' : '',
    s.phase === 'paused' ? 'Paused: ' + line(s.reason) : '',
    'Next: ' + nextLabel(s),
  ]
    .filter(Boolean)
    .join('\n\n');
}
