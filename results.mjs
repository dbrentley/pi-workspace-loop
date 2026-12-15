// Display only controller-accepted results. Never turn a model-proposed filename into an evidence link.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { current, version } from './evidence.mjs';
import { workspaceOutput } from './boundary.mjs';
import { legacyQuestion } from './scope.mjs';
import { unsupportedStatus } from './workload.mjs';
import { nextTask, blockedRoots, rootMessage } from './scheduling.mjs';
import { profileLine } from './workload.mjs';
import { changeLines } from './memory.mjs';
import { coverage } from './investigation.mjs';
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
function excerpt(text, limit) {
  const value = String(text || '').trim();
  if (value.length <= limit) return value;
  const head = value.slice(0, Math.floor(limit * 0.62)).replace(/\s+\S*$/, '');
  const tail = value.slice(-Math.floor(limit * 0.34)).replace(/^\S*\s+/, '');
  return head + ' …\n… ' + tail;
}
// Build links from observed, version-matched paths, never model prose. Keep
// screenshots separate: saving an image does not prove anyone examined it.
function handoffLinks(s, tasks, proof, cwd, full) {
  const links = new Map(),
    stamps = new Map();
  function add(file, stamp, label) {
    if (!file || !stamp || links.has(file) || !workspaceOutput(file, cwd)) return;
    if (!stamps.has(file)) stamps.set(file, version(file, cwd));
    const url = link({ path: file }, cwd);
    if (url && stamps.get(file) === stamp) links.set(file, `${label}: ${line(file)} — ${url}`);
  }
  const touched = [...new Set(tasks.flatMap((t) => t.touched || []))];
  const priority = (p) =>
    /(?:^|\/)index\.html?$/i.test(p)
      ? 0
      : /^(?:\.build|\.loop-tmp)\//.test(p)
        ? 3
        : s.goal?.includes(p)
          ? 1
          : 2;
  for (const file of touched.sort((a, b) => priority(a) - priority(b)))
    for (const p of proof)
      add(file, p.versions?.[file], priority(file) === 3 ? 'Working file' : 'Changed file');
  for (const a of [...(s.goalLoop?.assets || [])].reverse())
    if (current(a, cwd)) add(a.path, a.versions?.[a.path], 'Capture');
  for (const p of proof) {
    if (p.path) add(p.path, p.versions?.[p.path], p.capture ? 'Capture' : 'Evidence');
    for (const file of p.runs || []) add(file, p.versions?.[file], 'Check');
    if (p.url && current(p, cwd)) {
      const url = link({ url: p.url }, cwd);
      if (url) links.set(url, 'Evidence: ' + url);
    }
  }
  const all = [...links.values()];
  return full || all.length <= 6 ? all : [...all.slice(0, 6), `+ ${all.length - 6} more in /loop results`];
}
export function goalCard(s, cwd, full = false, includeReceipts = full) {
  const tasks = (s.workflow?.tasks || []).filter((t) => t.state === 'verified' && !unsupported(s, t));
  const proof = [...(s.finalResult?.proof || s.evidence || []), ...tasks.flatMap((t) => t.proof || [])];
  const title =
    (historical(s, cwd) ? 'Historical completion — evidence changed: ' : 'complete: ') +
    excerpt(line(s.goal), full ? Infinity : 160);
  const changes = changeLines(s, cwd, full ? 64 : 4);
  const work = tasks
    .map((t) => t.summary || t.outcome)
    .filter(Boolean)
    .join('\n');
  const conflict =
    changes.some((l) => /^(Created|Modified) /.test(l)) &&
    /\bno (?:code |file )?changes? (?:were |was )?(?:needed or made|made)\b/i.test(work);
  const review = s.finalResult?.summary || s.actions?.at(-1);
  const links = handoffLinks(s, tasks, proof, cwd, full);
  // Older boards can have accepted path observations without a version.
  // Keep their evidence references separate from version-checked outputs.
  const legacy = !s.goalLoop && [
    ...new Set(
      proof
        .filter((p) => p.path && !p.versions?.[p.path])
        .map((p) => link(p, cwd))
        .filter(Boolean),
    ),
  ];
  const labels = new Map([
    ['browser', 'browser observations'],
    ['execution', 'command results'],
    ['console', 'console inspection'],
    ['pixels', 'pixel checks'],
    ['read', 'file inspection'],
    ['grep', 'file inspection'],
    ['ls', 'workspace inspection'],
    ['find', 'workspace inspection'],
  ]);
  const kinds = (items) =>
    [...new Set(items.map((p) => labels.get(p.kind || p.tool) || p.kind || p.tool).filter(Boolean))].join(
      ', ',
    );
  const workChecks = kinds(tasks.flatMap((t) => t.proof || []));
  const reviewChecks = kinds(s.finalResult?.proof || s.evidence || []);
  const receipts = [...new Set(proof.filter((p) => p.id).map((p) => `${p.tool}:${p.id}`))];
  const chat = full && !includeReceipts;
  const heading = (label) => (chat ? `### ${label}\n\n` : label + '\n');
  return [
    chat ? '## Loop complete\n\n' + title.replace(/^complete: /, '') : title,
    full &&
      s.goalLoop?.initialWork &&
      !work.includes(s.goalLoop.initialWork) &&
      heading('Earlier implementation (before review fixes; not final proof)') + s.goalLoop.initialWork,
    changes.length && heading('Observed file changes') + changes.map((l) => '- ' + l).join('\n'),
    conflict &&
      'Correction: this run changed files. A no-change statement in the implementation notes does not describe the whole run.',
    work && work !== review && heading('Work performed') + excerpt(work, full ? Infinity : 640),
    links.length &&
      heading('Files and links') +
        (chat
          ? links.map((l) => '- ' + l.replace(/ — (file:[^\s<>]+)$/, ' — <$1>')).join('\n')
          : links.join('\n')),
    review && heading(tasks.length ? 'Final review' : 'Result') + excerpt(review, full ? Infinity : 540),
    legacy?.length && legacy.map((url) => 'Evidence: ' + url + ' (unversioned)').join('\n'),
    [
      workChecks && 'Implementation evidence: ' + workChecks,
      s.goalLoop?.challenge &&
        !proof.some((p) => p.kind === 'execution' || (p.kind === 'browser' && p.interacted)) &&
        'Limitation: no execution or browser interaction in the accepted evidence. Static inspection is not a runtime check.',
      reviewChecks && (tasks.length ? 'Review evidence: ' : 'Evidence: ') + reviewChecks,
    ]
      .filter(Boolean)
      .join('\n'),
    tasks.length && !s.goalLoop && 'Verified tasks: ' + tasks.length,
    includeReceipts && receipts.length && 'Receipts: ' + receipts.join(', '),
    s.quarantine && 'Unconfirmed actions were not counted as proof. See /loop history.',
    (s.i || s.usage) &&
      'Run: ' +
        [s.i && `${s.i} iteration${s.i === 1 ? '' : 's'}`, usageLine(s.usage)].filter(Boolean).join(' · '),
  ]
    .filter(Boolean)
    .join('\n\n');
}
export function resultsText(s, cwd) {
  if (!s) return 'No workspace loop.';
  if (s.goalLoop) {
    if (s.phase === 'complete') return goalCard(s, cwd, true);
    return [
      s.phase + ': ' + s.goal,
      activityLine(s),
      ...changeLines(s, cwd),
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
    s.design?.research &&
      [
        `Public research: ${s.design.research.pages.length} retained pages. ${s.design.research.followup ? 'Targeted follow-up requested. ' : ''}Access is not proof of a claim.`,
        coverage(s.design.research),
        ...s.design.research.pages.map((p) => `Inspected at iteration ${p.iteration}: ${p.url}`),
      ]
        .filter(Boolean)
        .join('\n'),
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
