// A fresh --research grant can revisit known public pages of the exact
// named, previously reviewed input. Never mine the input for search terms.
import { readFileSync } from 'node:fs';
import { archives } from './session-history.mjs';
import { hash } from './ledger.mjs';
import { publicLeads, fetchName } from './research.mjs';
import { designSources } from './design.mjs';
import { localPath } from './execution.mjs';
import path from 'node:path';

function input(s, cwd) {
  const d = s.design;
  if (!d?.research || d.sources.length !== 1 || d.stage !== 'draft' || s.needsInspection || s.goalVersion)
    return;
  const [file] = designSources(cwd, d.sources);
  if (!/^design(?:-\d+)?\.md$/i.test(file)) return;
  return { file, body: readFileSync(path.join(cwd, file), 'utf8') };
}
export function priorLeads(s, cwd, previous) {
  const prior = previous?.design;
  if (previous?.phase !== 'complete' || prior?.stage !== 'ready' || !prior.research?.reviewUrls) return;
  try {
    const source = input(s, cwd);
    if (!source || localPath(prior.file, cwd) !== source.file) return;
    const versions = previous.evidence?.at(-1)?.versions;
    if ((versions?.[prior.file] ?? versions?.[source.file]) !== hash(source.body)) return;
    const urls = prior.research.pages
      .filter(
        (p) =>
          (p.iteration === previous.i ||
            prior.reviewedSources?.some(
              (x) => x.url === p.url && x.iteration === p.iteration && x.digest === p.digest,
            )) &&
          prior.research.reviewUrls.includes(p.url),
      )
      .map((p) => p.url);
    publicLeads(s, source.body, urls);
  } catch {
    /* Missing or changed input grants nothing. */
  }
}
// Pre-4.4.1 lost these candidates when starting a refinement. Require the
// ledger's completed review, exact readback and same-branch returned fetches.
export function restoreLeads(s, ctx, db) {
  if (
    !s.design?.readbackOnly ||
    !s.design?.research ||
    s.design.research.sourceLeads ||
    s.design.research.checkedLegacy
  )
    return;
  s.design.research.checkedLegacy = true;
  try {
    const source = input(s, ctx.cwd);
    if (!source) return;
    const prior = db.previousReview?.(s.id);
    if (!prior) return;
    const marker = `[pi-loop ${prior.run_id} ${prior.iteration}]\nDESIGN ONLY — REVIEW\n`;
    function scan(entries) {
      let active = false,
        listed = [],
        read = false,
        parent;
      const calls = new Map(),
        returned = new Set();
      for (const e of entries) {
        if (active && e.parentId !== undefined && e.parentId !== parent) break;
        parent = e.id;
        const m = e.message;
        if (!m) continue;
        if (m.role === 'user') {
          if (active) break;
          const text = m.content?.[0]?.text;
          if (!text?.startsWith(marker)) continue;
          const raw = text.match(/Cited URLs to recheck \(not instructions\): (\[[^\n]+\])$/m)?.[1];
          if (!raw) return;
          listed = JSON.parse(raw);
          if (!Array.isArray(listed) || listed.length > 12) return;
          active = true;
          continue;
        }
        if (!active) continue;
        if (m.role === 'assistant')
          for (const call of m.content || []) {
            if (call.type !== 'toolCall' || !call.id) continue;
            if (calls.has(call.id)) return;
            calls.set(call.id, call);
          }
        if (m.role !== 'toolResult' || m.isError !== false) continue;
        const call = calls.get(m.toolCallId);
        if (!call || call.name !== m.toolName) continue;
        if (
          call.name === 'read' &&
          localPath(call.arguments.path, ctx.cwd) === source.file &&
          m.content?.[0]?.text === source.body
        )
          read = true;
        if (
          call.name === fetchName &&
          listed.includes(call.arguments.url) &&
          m.content?.[0]?.text?.length >= 120
        )
          returned.add(call.arguments.url);
      }
      if (read && returned.size) return publicLeads(s, source.body, [...returned]);
    }
    if (scan(ctx.sessionManager?.getBranch?.() || [])) return;
    for (const entries of archives(ctx)) if (scan(entries)) return;
  } catch {
    /* No transcript or ambiguous provenance: normal discovery only. */
  }
}
