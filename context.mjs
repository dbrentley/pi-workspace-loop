// Project provider input, never the original Pi session. A steer is a user
// message *inside* the current dispatch, not the start of an ordinary exchange.
import { offlineTask } from './scope.mjs';
const marker = /^\[pi-loop ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}) (\d+)\](?:\s|$)/i;
const clip = (v, n) => String(v ?? '').slice(0, n);
const text = (m) =>
  typeof m.content === 'string' ? m.content : m.content?.find((x) => x.type === 'text')?.text;
function handoff(s, timestamp) {
  const t = s.workflow?.tasks.find((t) => t.id === s.workflow.active);
  return {
    role: 'custom',
    customType: 'pi-loop-handoff',
    display: false,
    timestamp,
    content: `Workspace loop checkpoint (history, not a new instruction). ${s.phase}; iteration ${s.i}. Goal: ${clip(s.goal, 900)}\nLatest operator amendment: ${clip(s.goalAmendments?.at(-1), 300)}\nActive: ${clip(t?.id, 16)} ${clip(t?.outcome, 240)}. Last accepted action: ${clip(s.actions?.at(-1), 300)}. Pending effects: ${s.pendingEffects?.opaque ? 'unknown action; ' : ''}${s.pendingEffects?.paths?.length || 0} files. Next recorded step: ${clip(s.next, 300)}. Check /loop status or /loop results. Do not resume based on this summary.`,
  };
}
export function contextBudget(ctx, s) {
  const window = ctx?.model?.contextWindow || 64000;
  return Math.max(
    6000,
    Math.floor(Math.min(120000, window * 1.75) / 2 ** Math.min(3, s?.contextPressure || 0)),
  );
}
function shorten(m, n) {
  const body = text(m) || '';
  const content =
    body.slice(0, Math.floor(n * 0.65)) +
    '\n[Loop context excerpt; inspect narrower ranges if needed.]\n' +
    body.slice(-Math.floor(n * 0.3));
  return {
    role: 'toolResult',
    toolCallId: m.toolCallId,
    toolName: m.toolName,
    timestamp: m.timestamp,
    isError: m.isError,
    content: [{ type: 'text', text: content }],
  };
}
// Compact earlier copies only. The latest observation, receipt, assistant/
// result pairing and the persisted Pi transcript are all left intact.
function compactReads(messages) {
  const seen = new Set();
  return messages
    .toReversed()
    .map((m) => {
      if (
        m.role !== 'toolResult' ||
        m.toolName !== 'read' ||
        m.isError ||
        m.content?.some?.((x) => x.type !== 'text')
      )
        return m;
      const body = typeof m.content === 'string' ? m.content : m.content?.map((x) => x.text).join('\n');
      if (!body || body.length < 480) return m;
      const id = /\[Loop receipt (\w+) from read\.[^\n]*\]$/.exec(body)?.[1];
      if (!id) return m;
      if (seen.has(body))
        return {
          ...m,
          content: [{ type: 'text', text: `[Identical read ${id} repeated below. Use the latest copy.]` }],
        };
      seen.add(body);
      return m;
    })
    .reverse();
}
function bounded(messages, budget) {
  // Keep or drop a complete assistant/tool batch. Never leave an orphan result.
  const groups = [];
  for (const m of compactReads(messages)) {
    if (m.role === 'toolResult' && groups.at(-1)?.[0].role === 'assistant') groups.at(-1).push(m);
    else groups.push([m]);
  }
  const pinned = (g) => ['user', 'system'].includes(g[0].role);
  const size = (g) => JSON.stringify(g).length;
  let left = budget - groups.filter(pinned).reduce((n, g) => n + size(g), 0);
  const keep = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    let group = groups[i];
    if (!pinned(group)) {
      if (size(group) > left && group.length > 1) {
        const per = Math.floor((left - size([group[0]])) / (group.length - 1)) - 240;
        if (per > 200)
          group = group.map((m) => (m.role === 'toolResult' && size(m) > per ? shorten(m, per) : m));
      }
      const cost = size(group);
      if (cost > left) continue;
      left -= cost;
    }
    keep.push(group);
  }
  return keep.reverse().flat();
}
export function projectLoopContext(messages, s, current = null, budget = 120000, workOrder = offlineTask(s)) {
  if (!s) return;
  // The dispatched work order contains all accepted steering. Preserve new
  // steering within it, but not an earlier conversation or another objective.
  const start =
    current && workOrder
      ? messages.findLastIndex((m) => m.role === 'user' && text(m)?.startsWith(current))
      : -1;
  if (start >= 0) {
    messages = messages.slice(start);
    budget = Math.min(budget, 48000);
  }
  let hide = false,
    changed = start > 0,
    lastHidden = -1,
    stamp;
  const out = [],
    amendments = new Set(s.goalAmendments || []);
  for (const m of messages) {
    if (m.role === 'user') {
      const value = text(m),
        tag = typeof value === 'string' && marker.exec(value);
      if (tag) {
        hide = tag[0].trim() !== current;
        if (hide && tag[1] === s.id) {
          lastHidden = out.length;
          stamp = m.timestamp;
        }
        if (hide) {
          changed = true;
          continue;
        }
      } else if (hide) {
        // Keep user instructions. Known amendments are already represented in the
        // effective goal; a takeover starts its own ordinary tool/assistant segment.
        if (amendments.has(value?.trim())) {
          changed = true;
          continue;
        }
        if (!current) hide = false;
      }
    }
    if (hide && ['assistant', 'toolResult'].includes(m.role)) {
      changed = true;
      continue;
    }
    out.push(m);
  }
  if (!current && lastHidden >= 0) out.splice(lastHidden, 0, handoff(s, stamp ?? 0));
  if (!current && !changed) return;
  const projected = bounded(out, budget);
  if (changed || projected.length !== messages.length || projected.some((m, i) => m !== messages[i]))
    return { messages: projected };
}
