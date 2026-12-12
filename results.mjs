// Display only controller-accepted results. Never turn a model-proposed filename into an evidence link.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { current } from './evidence.mjs';
const line = (s) =>
  String(s || '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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
  return proofCard(
    'Verified ' + t.id + ' — ' + line(t.outcome),
    t.summary || t.proof?.[0]?.note,
    t.proof,
    cwd,
  );
}
export function nextLabel(s) {
  const f = s.workflow;
  if (s.phase === 'complete') return 'None — goal complete.';
  if (f?.stage === 'audit') return 'Final audit against the original request.';
  const t =
    f?.tasks.find((t) => t.state === 'doing') ||
    f?.tasks.find(
      (t) =>
        t.state === 'todo' &&
        t.dependsOn.every((id) => f.tasks.some((v) => v.id === id && v.state === 'verified')),
    );
  return t ? t.id + ' — ' + line(t.outcome) : line(s.next);
}
export function goalCard(s, cwd) {
  const tasks = (s.workflow?.tasks || []).filter((t) => t.state === 'verified');
  const proof = [...(s.finalResult?.proof || s.evidence || []), ...tasks.flatMap((t) => t.proof || [])];
  return (
    proofCard('complete: ' + line(s.goal), s.finalResult?.summary || s.actions.at(-1), proof, cwd) +
    (tasks.length ? '\nVerified tasks: ' + tasks.length : '')
  );
}
export function resultsText(s, cwd) {
  if (!s) return 'No workspace loop.';
  const cards = (s.workflow?.tasks || [])
    .filter((t) => t.state === 'verified')
    .map((t) =>
      t.proof?.some((p) => !current(p, cwd))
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
  for (const t of f?.tasks || [])
    if (t.state !== 'verified' && t.previous)
      prior.add(proofCard('Historical — recheck ' + t.id, t.previous.summary, t.previous.proof, cwd));
  const title = s.phase === 'complete' ? 'complete: ' + line(s.goal) : 'Results so far — ' + s.phase;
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
    final,
    ...cards,
    ...prior,
    ...(!final && !cards.length && !prior.size ? ['No task has passed its acceptance check yet.'] : []),
    s.quarantine ? 'Unconfirmed actions set aside (not counted as proof). See /loop history.' : '',
    s.phase === 'paused' ? 'Paused: ' + line(s.reason) : '',
    'Next: ' + nextLabel(s),
  ]
    .filter(Boolean)
    .join('\n\n');
}
