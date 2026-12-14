// A captured file can survive dispatches; the live canvas cannot outlive
// its grant. Neither progress markers nor old checkpoint prose are receipts.
import { current } from './evidence.mjs';
import { visualChecks, probeRestricted } from './visual.mjs';

function active(s, turn) {
  const f = s.workflow;
  if (
    (!turn.native && !s.goalLoop) ||
    turn.inspectFirst ||
    turn.investigating ||
    s.needsInspection ||
    turn.version !== (s.goalVersion || 0) ||
    f?.stage !== 'execute' ||
    f.active !== turn.task
  )
    return;
  return f.tasks.find((t) => t.id === turn.task && t.state === 'doing');
}
export function rememberImage(s, turn, r, cwd) {
  if (!r.image || !r.capture || !r.presented || !r.invocation || !current(r, cwd)) return;
  const capture = active(s, turn)?.captures?.find(
    (c) => c.revision === turn.version && c.path === r.subject && current(c, cwd),
  );
  if (!capture || !Object.entries(capture.versions).every(([p, v]) => v && r.versions[p] === v)) return;
  capture.review = { digest: r.digest, invocation: r.invocation, versions: r.versions };
}
export function visualBank(s, turn, cwd) {
  const task = active(s, turn);
  if (!task) return;
  const checks = visualChecks(task),
    shot = checks.find((c) => c.kind === 'screenshot' && !c.existing),
    pixel = checks.find((c) => c.kind === 'pixels');
  if (!shot && !pixel) return;
  const frames = [],
    missing = [],
    pixels = [];
  if (shot)
    for (const c of task.captures || []) {
      if (c.revision !== turn.version || (shot.prefix && !c.path.startsWith(shot.prefix)) || !current(c, cwd))
        continue;
      const r = c.review;
      if (
        !r?.digest ||
        !r.invocation ||
        !current(r, cwd) ||
        !Object.entries(c.versions).every(([p, v]) => v && r.versions[p] === v)
      ) {
        missing.push(c.path);
        continue;
      }
      // Metadata only: no reconstructed text, quotations or full-document coverage.
      frames.push({
        ...r,
        kind: 'read',
        name: 'read',
        subject: c.path,
        artifact: c.path,
        body: '',
        image: true,
        presented: true,
        capture: true,
        banked: true,
      });
    }
  if (pixel && !probeRestricted(s, task))
    for (const [id, page] of turn.localPages || []) {
      const r = page.measurement;
      if (
        page.task === task.id &&
        r?.session &&
        page.session === r.session &&
        id === r.page &&
        r.rows >= pixel.minimum &&
        current(r, cwd)
      )
        pixels.push(r);
    }
  return { shot, pixel, frames, missing, pixels };
}
export function visualAdvice(s, turn, cwd) {
  const bank = visualBank(s, turn, cwd);
  if (!bank) return '';
  const { frames, missing, pixels, shot, pixel } = bank;
  return [
    'Visual evidence for this task: ',
    shot &&
      `Reviewed current captures: ${JSON.stringify(frames.map((r) => r.subject))}. Read these current unreviewed images individually before recapturing: ${JSON.stringify(missing)}. Need ${shot.minimum} distinct views, matching the requested scenes.`,
    pixel &&
      `Need ONE loop_pixels result covering the requested canvases. minimum counts drawn rows, NOT receipts. Current page/row counts: ${JSON.stringify(pixels.map((r) => [r.page, r.rows]))}.`,
    'When satisfied use loop_checkpoint result=verified with a measured summary. Omit evidence to attach the current reviewed captures and unambiguous pixel result automatically. Never copy historical IDs.',
  ]
    .filter(Boolean)
    .join(' ');
}
export function assembleVisual(s, turn, p, cwd) {
  if (p.result !== 'verified' && p.result !== 'complete') return;
  const bank = visualBank(s, turn, cwd);
  if (!bank) return;
  const auto = !p.evidence?.length && !p.citations?.length;
  const receipts = [...bank.frames, ...bank.pixels];
  for (const r of receipts) if (!turn.seen.some((x) => x.digest === r.digest)) turn.seen.push(r);
  if (!auto) return;
  if (bank.pixel && bank.pixels.length !== 1)
    throw Error(
      bank.pixels.length
        ? 'Multiple measured tabs. Cite the intended current pixel receipt and reviewed images.'
        : 'Show the required canvases and run loop_pixels once. No current passing measurement.',
    );
  if (bank.shot && new Set(bank.frames.map((r) => r.versions[r.subject])).size < bank.shot.minimum)
    throw Error(
      `Read the missing current views before verification: ${bank.missing.join(', ') || 'capture the remaining scenes'}.`,
    );
  return receipts.map((r) => r.digest);
}
