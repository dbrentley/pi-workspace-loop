// Ephemeral capabilities only. A page number (or even a matching URL) is not
// enough: require a live match to a controller-created isolated context.
import { randomUUID } from 'node:crypto';
import { localBrowserAllowed } from './local-checks.mjs';
import { version } from './evidence.mjs';
import { reviewAllowed, reviewEvidence } from './review.mjs';
export const tabName = 'loop_tabs',
  tabLimit = 3;
const reply = (text) => ({ content: [{ type: 'text', text }], details: {} });
function inventory(result) {
  const lines = result?.content?.flatMap((x) => (x.type === 'text' ? x.text.split(/\r?\n/) : [])) || [];
  const rows = new Map();
  for (const line of lines) {
    const m = /^\s*(\d+):\s+(.+)$/.exec(line);
    if (!m) continue;
    const id = Number(m[1]);
    if (rows.has(id)) return;
    rows.set(id, m[2]);
  }
  return rows.size ? rows : undefined;
}
export function matchesTab(row, tab) {
  const suffix = ' isolatedContext=' + tab.context;
  if (!row?.endsWith(suffix)) return false;
  const target = row.slice(0, -suffix.length).replace(/ \[selected\]$/, '');
  return target === tab.url || target.endsWith(' (' + tab.url + ')');
}
export function tabTool(active) {
  return {
    name: tabName,
    label: 'Manage loop tabs',
    description:
      'Use alone. Open/reuse workspace HTML {url}. Inspect {pageId}. Click {pageId,uid} or press {pageId,key} once and see a fresh snapshot. In review, {evidence:true} shows recorded UI observations. Only {} releases confirmed tabs.',
    defaultActive: false,
    exposure: 'model-only',
    executionMode: 'sequential',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 1 },
        evidence: { type: 'boolean' },
        pageId: { type: 'integer', minimum: 1 },
        uid: { type: 'string', pattern: '^[0-9]+_[0-9]+$' },
        key: { type: 'string', minLength: 1, maxLength: 64 },
      },
      additionalProperties: false,
    },
    async execute(id, args, signal, _update, ctx) {
      const { url, pageId, uid, key } = args;
      const { s, turn } = active();
      const valid = () =>
        turn &&
        turn === active().turn &&
        turn.tabCall === id &&
        !!id &&
        turn.version === (active().s?.goalVersion || 0) &&
        !signal?.aborted &&
        !turn.cutout &&
        !turn.inspectFirst;
      if (!valid()) return reply('No active tab request.');
      const tabs = turn.tabs;
      async function call(name, input, raw = false) {
        if (!valid() || !ctx.tools.some((t) => t.name === name)) return;
        turn.tabChild = { name, input: { ...input }, parent: id };
        try {
          const out = await ctx.executeTool(name, input, { signal });
          if (valid() && raw) return out;
          if (!out.isError && valid()) return inventory(out.result);
        } finally {
          delete turn.tabChild;
        }
      }
      try {
        const audit = s.workflow.stage === 'audit';
        if (args.evidence === true && Object.keys(args).length === 1 && s.goalLoop && audit) {
          const text = reviewEvidence(s, turn, ctx.cwd);
          if (text.startsWith('Recorded') && !turn.reviewVisited) {
            turn.reviewVisited = true;
            if (turn.watch) turn.watch.batch.observed = true;
          }
          return reply(text);
        }
        if (pageId !== undefined) {
          const tab = tabs.get(pageId),
            page = turn.localPages.get(pageId);
          if (
            !Number.isSafeInteger(pageId) ||
            !tab ||
            !page?.session ||
            (audit
              ? !tab.review ||
                !reviewAllowed(s, turn, tab.url, ctx.cwd, uid !== undefined || key !== undefined)
              : s.workflow.stage !== 'execute' || tab.review) ||
            url !== undefined ||
            (uid !== undefined && key !== undefined) ||
            Object.keys(args).some((k) => !['pageId', 'uid', 'key'].includes(k))
          )
            return reply('Use one managed pageId and at most one action.');
          const current = async () => {
            const rows = await call(tab.ns + 'list_pages', {});
            return (
              valid() &&
              matchesTab(rows?.get(pageId), tab) &&
              page.session === tab.session &&
              turn.localPages.get(pageId) === page &&
              page.task === turn.task &&
              page.namespace === tab.ns &&
              !!page.version &&
              version(page.file, ctx.cwd) === page.version
            );
          };
          if (!(await current()))
            return reply('Page identity or file version not confirmed. No action taken.');
          const text = (out) =>
            out?.result?.content
              ?.filter((c) => c.type === 'text')
              .map((c) => c.text)
              .join('\n') || '';
          let result = '';
          if (uid !== undefined || key !== undefined) {
            if (!page.view || (uid !== undefined && !page.labels?.has(uid)))
              return reply('Inspect {pageId} first and choose a unique current control.');
            const action = await call(
              tab.ns + (uid !== undefined ? 'click' : 'press_key'),
              uid !== undefined ? { pageId, uid } : { pageId, key },
              true,
            );
            result = text(action).slice(0, 1600);
            if (!action || action.isError)
              return reply('Input not confirmed; inspect before trying another action. ' + result);
            if (!(await current()))
              return reply('Input sent; page changed or unavailable. Do not repeat. ' + result);
          }
          const snapshot = await call(tab.ns + 'take_snapshot', { pageId }, true);
          return reply(
            [
              result,
              snapshot && !snapshot.isError
                ? 'Current snapshot:'
                : 'Snapshot not confirmed. Do not repeat input.',
              text(snapshot),
            ]
              .filter(Boolean)
              .join('\n'),
          );
        }
        if (Object.keys(args).some((k) => k !== 'url')) return reply('Supply pageId to inspect or interact.');
        if (url !== undefined) {
          if (
            (audit ? !reviewAllowed(s, turn, url, ctx.cwd) : s.workflow.stage !== 'execute') ||
            !localBrowserAllowed({ op: 'new_page', args: { url } }, turn.localPages, ctx.cwd)
          )
            return reply(
              'Use an approved current workspace file URL. Review is limited to previously verified local browser targets.',
            );
          for (const [pageId, t] of tabs) {
            const p = turn.localPages.get(pageId);
            if (
              !!t.review === audit &&
              t.url === url &&
              p?.session &&
              p.session === t.session &&
              version(p.file, ctx.cwd) === p.version
            ) {
              const rows = await call(t.ns + 'list_pages', {});
              if (matchesTab(rows?.get(pageId), t))
                return reply(
                  `Reuse pageId ${pageId}. Take a fresh snapshot with loop_tabs {"pageId":${pageId}}.`,
                );
              if (!rows || rows.has(pageId))
                return reply('Existing tab identity not confirmed. No duplicate opened.');
              tabs.delete(pageId);
              turn.localPages.delete(pageId);
            }
          }
          if (tabs.size + (turn.unmanaged?.size || 0) >= tabLimit)
            return reply('Three tab limit reached. Reuse a current page or release with loop_tabs {}.');
          const ns = ['mcp__chrome_devtools__', 'mcp__chrome__'].find((prefix) =>
            ['new_page', 'list_pages', 'close_page'].every((op) =>
              ctx.tools.some((t) => t.name === prefix + op),
            ),
          );
          if (!ns) return reply('Chrome new_page, list_pages and close_page are needed for managed tabs.');
          const context = 'loop-' + randomUUID();
          const tab = { url, context, ns, review: audit };
          // Reserve before opening. An ambiguous result never frees capacity for a
          // flood of retries, nor gives us authority to close an unidentified tab.
          tabs.set(context, tab);
          const previous = new Map(turn.localPages);
          const rows = await call(ns + 'new_page', { url, isolatedContext: context });
          const matches = [...(rows || [])].filter(([, row]) => matchesTab(row, tab));
          const pageId = matches.length === 1 ? matches[0][0] : null;
          const grant = turn.localPages.get(pageId);
          if (!pageId || !grant?.session || previous.has(pageId) || tabs.has(pageId)) {
            // A malformed response may have looked like an ordinary selected
            // tab to the browser adapter. Do not leave that provisional grant.
            for (const [key, page] of turn.localPages)
              if (previous.get(key) !== page) turn.localPages.delete(key);
            return reply('Open not confirmed in an isolated context. No automatic close.');
          }
          tabs.delete(context);
          tabs.set(pageId, { ...tab, session: grant.session });
          return reply(`Opened pageId ${pageId}. Reuse it for this file.`);
        }
        if (/\b(?:do not|don't|never) close\b[^.;\n]{0,48}\b(?:tabs?|pages?|browser)\b/i.test(s.goal || ''))
          return reply('The operator prohibited tab closure.');
        turn.cleanupAttempted = true;
        let closed = 0;
        for (const [pageId, t] of tabs) {
          if (!Number.isSafeInteger(pageId) || !valid() || turn.localPages.get(pageId)?.session !== t.session)
            continue;
          const rows = await call(t.ns + 'list_pages', {});
          if (!rows) continue;
          if (!rows.has(pageId)) {
            tabs.delete(pageId);
            turn.localPages.delete(pageId);
            continue;
          }
          if (
            rows.size < 2 ||
            !matchesTab(rows.get(pageId), t) ||
            turn.localPages.get(pageId)?.session !== t.session
          )
            continue;
          const after = await call(t.ns + 'close_page', { pageId });
          if (after && !after.has(pageId)) {
            tabs.delete(pageId);
            closed++;
          }
        }
        return reply(
          `Closed ${closed} loop tabs. ${tabs.size} unconfirmed or retained; never close these manually on behalf of the loop.`,
        );
      } finally {
        delete turn.tabCall;
      }
    },
  };
}
