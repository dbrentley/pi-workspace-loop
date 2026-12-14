// A scratch receipt is not general deletion authority. Only newly created,
// unchanged scratch files in this goal revision can be individually retired.
import fs from 'node:fs';
import path from 'node:path';
import { workspaceOutput } from './boundary.mjs';
import { version, current } from './evidence.mjs';
import { record, hash } from './ledger.mjs';
export const cleanupName = 'loop_cleanup';
export function cleanupRequested(s) {
  return (
    !!s.goalLoop &&
    /(?:^|[.\n;])\s*(?:please\s+)?(?:remove|delete|clean up)\s+(?:only\s+)?your (?:own )?(?:unnecessary )?(?:temporary|temp|scratch) (?:files|artifacts)\b/i.test(
      s.goal,
    ) &&
    !/(?:\bnot\b|don't|never|avoid|without)\s+(?:ever\s+)?(?:remov|delet|clean)|\b(?:retain|preserve|keep)\b[^.;\n]{0,50}\b(?:temporary|scratch|temp)\b/i.test(
      s.goal,
    )
  );
}
function identity(p, cwd) {
  if (!/^\.(?:loop-tmp|build)\/[\w-][\w.-]{0,160}$/.test(p) || !workspaceOutput(p, cwd)) return;
  try {
    const st = fs.lstatSync(path.resolve(cwd, p), { bigint: true });
    if (st.isFile() && st.nlink === 1n && st.ino)
      return hash([st.dev, st.ino, st.ctimeNs, version(p, cwd)].join(':'));
  } catch {}
}
export function rememberScratch(s, p, cwd, stamp) {
  if (
    !cleanupRequested(s) ||
    !stamp ||
    s.goal.toLowerCase().includes(path.basename(p).toLowerCase()) ||
    s.keptFiles?.includes(p) ||
    s.workflow.sources.some((x) => x.path === p)
  )
    return;
  const token = identity(p, cwd);
  if (!token || version(p, cwd) !== stamp) return;
  const list = (s.goalLoop.scratch ??= []);
  if (list.length < 64 && !list.some((x) => x.path === p)) list.push({ path: p, token });
}
export function cleanupTool(active, persist) {
  const reply = (text) => ({ content: [{ type: 'text', text }], details: {} });
  return {
    name: cleanupName,
    label: 'Remove owned scratch file',
    description:
      'Use alone. {} lists eligible scratch paths. {path} removes one unchanged, unnecessary loop scratch file only. Never use for a deliverable.',
    defaultActive: false,
    exposure: 'model-only',
    executionMode: 'sequential',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', minLength: 1 } },
      additionalProperties: false,
    },
    async execute(id, { path: p }, signal, _update, ctx) {
      const { s, turn } = active();
      if (
        !id ||
        turn?.cleanupCall !== id ||
        !turn.cleanup ||
        turn.version !== (s.goalVersion || 0) ||
        signal?.aborted ||
        turn.cutout ||
        turn.inspectFirst ||
        s.workflow.stage !== 'execute' ||
        !cleanupRequested(s)
      )
        return reply('No active scratch request.');
      delete turn.cleanupCall;
      const list = s.goalLoop.scratch || [];
      const eligible = (x) => !!x.token && identity(x.path, ctx.cwd) === x.token;
      if (!p)
        return reply(
          'Eligible scratch files: ' +
            JSON.stringify(list.filter(eligible).map((x) => x.path)) +
            '. Preserve anything else and disclose it. Do not retry shell cleanup.',
        );
      const entry = list.find((x) => x.path === p);
      if (!entry || !eligible(entry))
        return reply('Not confirmed as unchanged owned scratch. Preserve and disclose it.');
      // Consume the one-use grant durably before unlink. A crash never retries.
      s.goalLoop.scratch = list.filter((x) => x !== entry);
      record(s, 'scratch-intent', { target: hash(p) });
      if (!persist() || signal?.aborted || !eligible(entry))
        return reply('Cleanup not confirmed. Inspect; do not retry.');
      try {
        fs.unlinkSync(path.resolve(ctx.cwd, p));
      } catch {
        return reply('Could not remove scratch file. Preserve and disclose it.');
      }
      const t = s.workflow.tasks[0];
      t.touched = t.touched.filter((v) => v !== p);
      turn.seen = turn.seen.filter((r) => current(r, ctx.cwd));
      record(s, 'scratch-removed', { target: hash(p) });
      persist();
      return reply('Removed owned scratch file: ' + p);
    },
  };
}
