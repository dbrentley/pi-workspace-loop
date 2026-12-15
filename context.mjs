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
  const suffix = Array.isArray(m.content) && m.content.length > 1 && m.content.at(-1);
  const receipt = suffix?.text?.match(/^\[Loop receipt [a-f0-9]{16} from [^\n]+\]$/)?.[0];
  const image = Array.isArray(m.content) && m.content.some((x) => x.type === 'image');
  const content = image
    ? '[Earlier image omitted; inspect individually if needed.]\n' + (suffix?.text || '').slice(-350)
    : body.slice(0, Math.floor(n * 0.65)) +
      '\n[Loop context excerpt; inspect narrower ranges if needed.]\n' +
      body.slice(-Math.floor(n * 0.3)) +
      (receipt ? '\n' + receipt : '');
  return {
    role: 'toolResult',
    toolCallId: m.toolCallId,
    toolName: m.toolName,
    timestamp: m.timestamp,
    isError: m.isError,
    content: [{ type: 'text', text: content }],
  };
}
// Index only later, actually retained text. Mixed reads often have no receipt.
// Keep distinct/changed lines, user boundaries and all tool-result pairs intact.
function compactReads(group, later, remember) {
  const calls = group[0].content;
  if (group.length < 2 || !Array.isArray(calls)) return group;
  const reads = new Map(
    calls.filter((c) => c.type === 'toolCall' && c.name === 'read').map((c) => [c.id, c.arguments]),
  );
  return group.map((m) => {
    const args = reads.get(m.toolCallId);
    if (!args?.path || m.toolName !== 'read' || m.isError || m.content?.some?.((x) => x.type !== 'text'))
      return m;
    const body = typeof m.content === 'string' ? m.content : m.content?.map((x) => x.text).join('\n');
    if (!body || body.length < 480) return m;
    const first = args.offset ?? 1;
    const lines = body.split('\n');
    const known = later.get(args.path);
    remember.push(() => {
      const map = later.get(args.path) || new Map();
      later.set(args.path, map);
      lines.forEach((line, i) => {
        if (i < (args.limit ?? Infinity) && !map.has(first + i)) map.set(first + i, line);
      });
    });
    if (!known) return m;
    const out = [];
    let start;
    for (let i = 0; i <= lines.length; i++) {
      if (i < lines.length && i < (args.limit ?? Infinity) && known.get(first + i) === lines[i]) {
        start ??= i;
        continue;
      }
      if (start != null) out.push(`[Lines ${first + start}–${first + i - 1} repeated below.]`);
      start = undefined;
      if (i < lines.length) out.push(lines[i]);
    }
    const shorter = out.join('\n');
    return shorter.length + 200 < body.length ? { ...m, content: [{ type: 'text', text: shorter }] } : m;
  });
}
// Snapshot UIDs rotate on every inspection. Keep the latest controls and
// every changed line; don't pay repeatedly for the same accessibility tree.
// Index only a full, retained direct result within this user segment.
function compactSnapshots(group, pages, remember) {
  if (group.length !== 2 || !Array.isArray(group[0].content)) return group;
  const [assistant, m] = group;
  if (
    !(m.toolName === 'loop_tabs' || /^mcp__chrome(?:_devtools)?__take_snapshot$/.test(m.toolName)) ||
    m.isError ||
    !Array.isArray(m.content) ||
    m.content.some((x) => x.type !== 'text')
  )
    return group;
  const call = assistant.content.find(
    (c) => c.type === 'toolCall' && c.id === m.toolCallId && c.name === m.toolName,
  );
  if (!Number.isSafeInteger(call?.arguments?.pageId)) return group;
  const body = m.content.map((c) => c.text).join('\n');
  if (body.length < 800 || (m.toolName === 'loop_tabs' && !/^Current snapshot:$/m.test(body))) return group;
  const key = m.toolName + ':' + call.arguments.pageId;
  const lines = body.split('\n');
  const normalize = (line) => line.replace(/^(\s*uid=)\d+_\d+\s+/, '$1 ');
  const known = pages.get(key);
  if (!known) {
    remember.push(() => pages.set(key, lines.map(normalize)));
    return group;
  }
  const out = [];
  let count = 0;
  for (let i = 0; i <= lines.length; i++) {
    const line = lines[i];
    if (line && /^\s*uid=\d+_\d+\s+/.test(line) && normalize(line) === known[i]) {
      count++;
      continue;
    }
    if (count) out.push(`[${count} unchanged snapshot lines; use later UIDs.]`);
    count = 0;
    if (line !== undefined) out.push(line);
  }
  const text = out.join('\n');
  return text.length + 200 < body.length ? [assistant, { ...m, content: [{ type: 'text', text }] }] : group;
}
// The expensive part of a write is the assistant request, not its tiny
// result. Keep the pairing and real outcome rather than making a successful
// save disappear. This projection is never the journal or an executable call.
function compactRequest(group, limit) {
  const [assistant, ...results] = group;
  if (!results.length || !Array.isArray(assistant.content) || JSON.stringify(assistant).length <= limit)
    return group;
  const content = assistant.content
    .filter((c) => c.type !== 'thinking')
    .map((c) => {
      if (c.type === 'text' && c.text.length > 1600)
        return { ...c, text: c.text.slice(0, 800) + '\n[Earlier prose omitted]\n' + c.text.slice(-600) };
      if (
        c.type !== 'toolCall' ||
        !['write', 'edit'].includes(c.name) ||
        !c.arguments ||
        JSON.stringify(c.arguments).length < 1800
      )
        return c;
      const { path } = c.arguments;
      const note =
        '[Payload omitted from context. Check the paired result. Read the current file before continuing; prefer targeted edits.]';
      return {
        ...c,
        arguments:
          c.name === 'write' ? { path, content: note } : { path, edits: [{ oldText: note, newText: note }] },
      };
    });
  return [{ ...assistant, content }, ...results];
}
function bounded(messages, budget) {
  // Keep or drop a complete assistant/tool batch. Never leave an orphan result.
  const groups = [];
  for (const m of messages) {
    if (m.role === 'toolResult' && groups.at(-1)?.[0].role === 'assistant') groups.at(-1).push(m);
    else groups.push([m]);
  }
  const pinned = (g) => ['user', 'system'].includes(g[0].role);
  // Base64 length is not a token count. Budget a single recent image
  // separately, keeping its exact bytes and the corresponding tool result.
  // Older frames retain compact receipt text rather than paying for every
  // image on every request. Never split an assistant/result batch.
  const size = (g) => JSON.stringify(g).length;
  let imageSent = false;
  let left = budget - groups.filter(pinned).reduce((n, g) => n + size(g), 0);
  const keep = [],
    later = new Map(),
    snapshots = new Map();
  for (let i = groups.length - 1; i >= 0; i--) {
    let group = groups[i];
    if (pinned(group)) {
      later.clear();
      snapshots.clear();
    } else {
      const remember = [];
      group = compactRequest(group, Math.min(12000, Math.floor(left / 2)));
      group = compactReads(group, later, remember);
      group = compactSnapshots(group, snapshots, remember);
      let image;
      if (group.length > 1)
        group = group.map((m) => {
          if (m.role !== 'toolResult' || !Array.isArray(m.content)) return m;
          const images = m.content.filter((x) => x.type === 'image' && x.data);
          if (!images.length) return m;
          if (imageSent || image || images.length !== 1 || images[0].data.length > 6000000)
            return shorten(m, 500);
          image = images[0];
          return m;
        });
      const costOf = (g) => size(g) - (image ? Math.max(0, image.data.length - 6000) : 0);
      if (costOf(group) > left && group.length > 1) {
        remember.length = 0;
        const per = Math.floor((left - size([group[0]])) / (group.length - 1)) - 240;
        if (per > 200)
          group = group.map((m) =>
            m.role === 'toolResult' && size(m) > per && !(image && m.content?.includes?.(image))
              ? shorten(m, per)
              : m,
          );
      }
      const cost = costOf(group);
      if (cost > left) continue;
      if (image) imageSent = true;
      left -= cost;
      for (const add of remember) add();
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
    // The displayed handoff is for the operator. Keep the existing compact
    // context handoff; don't re-import historical output as instructions.
    if (m.role === 'custom' && m.customType === 'loop-result') {
      changed = true;
      continue;
    }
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
