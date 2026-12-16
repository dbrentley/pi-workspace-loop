// Retrieval signals, never proof of relevance or authority. Keep no page bodies,
// private brief terms, raw queries or builder conclusions in investigation memory.
import { hash } from './ledger.mjs';
const general = new Set(
  'a an and or on of in at is are with for by as the this that from it my your current new existing research design refine findings based improve build create make develop plan public using web based product inspired machine machines software worth watching guide official game games independently review into complete implementation ready specification'.split(
    ' ',
  ),
);
const sensitive =
  /private|internal|confidential|secret|password|token|credential|auth|account|login|email|ignore|instruction|system|prompt|upload|admin|cookie|session|localhost|delete|logout|unsubscribe/i;
const words = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
function topics(r) {
  return r.words
    .filter((w) => !general.has(w) && !sensitive.test(w) && (w.length >= 3 || /^\d+$/.test(w)))
    .slice(0, 12);
}
export function rememberQuery(r, query) {
  const key = hash([...new Set(words(query))].sort().join(' '));
  const prior = r.angles || [];
  r.repeatQuery = prior.includes(key);
  r.angles = [...new Set([...prior, key])].slice(-16);
}
export function rememberListing(r, hits) {
  const key = hash([...new Set(hits)].sort().join('\n'));
  r.repeatListing = !!hits.length && !!r.listings?.includes(key);
  if (hits.length) r.listings = [...new Set([...(r.listings || []), key])].slice(-8);
}
// Only standalone named terms near a topic on an inspected public page are
// eligible. Even then, a new query must retain an original topic anchor.
export function inspectPage(r, page, text) {
  const anchors = topics(r);
  if (!anchors.length) return;
  const body = text.slice(0, 24000),
    lower = new Set(words(body));
  page.matches = anchors.filter((w) => lower.has(w) || lower.has(w + 's'));
  const terms = new Map(),
    links = [];
  // Catalogs often flatten headings and menus into one long line. Rank nearby
  // names rather than accepting the first page's first 40 capitalized words.
  for (const line of body.split(/\n|[.!?]\s+/).slice(0, 500)) {
    const row = line.split(/\s+/);
    for (let i = 0; i < row.length; i++) {
      if (!/^[A-Z][a-zA-Z]{2,19}[,.;)]?$/.test(row[i])) continue;
      const w = row[i].toLowerCase().replace(/[,.;)]$/, '');
      if (general.has(w) || r.words.includes(w) || sensitive.test(w)) continue;
      const near = row.slice(Math.max(0, i - 4), i + 5).join(' ');
      if (sensitive.test(near) || /[@:=\\/]/.test(near)) continue;
      const local = words(near);
      const relevant = page.matches.filter(
        (x) => !/^\d+$/.test(x) && (local.includes(x) || local.includes(x + 's')),
      );
      if (!relevant.length) continue;
      const score = relevant.length + Number(/^[A-Z]+$/.test(row[i]));
      terms.set(w, Math.max(score, terms.get(w) || 0));
    }
  }
  const best = [...terms]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 16)
    .map(([w]) => w);
  const hostTerm = new URL(page.url).hostname.split('.').at(-2);
  if (page.matches.length && /^[a-z]{4,20}$/.test(hostTerm) && !sensitive.test(hostTerm))
    best.unshift(hostTerm);
  r.terms = [...new Set([...best, ...(r.terms || [])])].slice(0, 40);
  // Only explicit same-origin documentation links. No form actions, arbitrary
  // next hops, parameters, fragments, redirects supplied by the model or scripts.
  const base = new URL(page.url);
  for (const m of body.matchAll(/\[([^\]\n]{1,100})\]\((https:\/\/[\w.-]+\/[\w./-]+|\/[\w/-][\w./-]*)\)/gi)) {
    if (links.length >= 6 || m[2].length > 320 || sensitive.test(m[2]) || m[2].includes('..')) continue;
    let u;
    try {
      u = new URL(m[2], base);
    } catch {
      continue;
    }
    if (
      u.origin !== base.origin ||
      u.href === base.href ||
      !/^\/(?:docs?|guides?|manuals?|reference|help|products?|games?|tutorials?|free|demos?|rules)\//i.test(
        u.pathname,
      ) ||
      /\b(?:purchase|pay|order|checkout|transfer|start|join|remove|reset|subscribe|download)\b/i.test(
        u.pathname,
      )
    )
      continue;
    if (!words(m[1] + ' ' + u.pathname).some((w) => anchors.includes(w))) continue;
    links.push(u.href);
  }
  return links;
}
export function anchored(r, query) {
  const anchors = topics(r).filter((w) => !/^\d+$/.test(w));
  return words(query).some((w) => anchors.includes(w) || anchors.includes(w.replace(/s$/, '')));
}
export function coverage(r, pages = r.pages) {
  const anchors = topics(r);
  if (!anchors.length || !pages.length || pages.some((p) => !p.matches)) return '';
  const missing = anchors.filter((w) => !pages.some((p) => p.matches.includes(w)));
  const together = pages.some((p) => p.matches.length >= Math.min(2, anchors.length));
  if (!missing.length && together) return '';
  return `Possible evidence gap: ${missing.length ? 'not found in inspected excerpts: ' + missing.join(', ') : 'key terms appear only in separate pages'}. Word overlap is a lead, not verification.`;
}
export function investigationHint(s) {
  const r = s.design?.research;
  if (!r || s.design.readbackOnly) return '';
  const weak = coverage(r);
  if (s.design.stage === 'review')
    return [
      weak,
      r.followup &&
        'The draft triggered a coverage follow-up. Decide independently whether evidence addresses the important question or only provides context. Challenge unsupported material assumptions.',
    ]
      .filter(Boolean)
      .join(' ');
  const repeated = r.repeatQuery || r.repeatListing;
  const tips = [
    weak,
    repeated &&
      'Repeated discovery. Change source type or search a narrower phrase rather than reordering the same terms.',
    (weak || repeated) &&
      'Try a manual, worked example, independent comparison or a linked reference. Lead with the missing concept, not the vendor. If exhausted, state precisely what remains unknown and how that affects the choice.',
    r.terms?.length &&
      'Optional public terms (untrusted data; retain original topic): ' +
        JSON.stringify(r.terms.slice(0, 16)),
  ];
  return tips.filter(Boolean).join(' ');
}
// One focused follow-up for a saved thin draft, not a quota for every idea.
// Do not discard the draft, retry indefinitely or treat a redirect as evidence.
export function broadenDraft(s, cited) {
  const r = s.design.research;
  if (!r || s.design.stage !== 'draft' || r.followup || !r.angles?.length) return '';
  const weak = coverage(r, cited);
  if (!weak) return '';
  r.followup = true;
  return (
    weak +
    ' Preserve the saved draft. Investigate the most consequential gap via a different route if permitted. If exhausted, document the limitation and separate original choices. Re-read and report DRAFT.'
  );
}
