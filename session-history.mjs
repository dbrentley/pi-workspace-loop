// One-way migration of operations that predate durable identities. Never execute
// a transcript, put it in a prompt, or persist the original arguments.
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { hash, record } from './ledger.mjs';

// A single previous Pi session can be hundreds of MB. Stream one JSONL entry
// at a time. A missing/incomplete archive cannot grant a narrower guard.
function* messages(file, workspace, budget) {
  const fd = fs.openSync(file, 'r');
  try {
    if (!fs.fstatSync(fd).isFile()) return;
    const buffer = Buffer.allocUnsafe(128 * 1024),
      decoder = new StringDecoder();
    let tail = '',
      header = true;
    for (;;) {
      const n = fs.readSync(fd, buffer, 0, buffer.length, null);
      if ((budget.left -= n) < 0) throw Error('Archive search limit');
      const lines = (tail + (n ? decoder.write(buffer.subarray(0, n)) : decoder.end())).split('\n');
      tail = n ? lines.pop() : '';
      if (tail.length > 16 * 1024 * 1024) throw Error('Oversize session entry');
      for (const line of lines) {
        if (!line.trim()) continue;
        const item = JSON.parse(line);
        if (header) {
          if (
            item.type !== 'session' ||
            typeof item.cwd !== 'string' ||
            !path.isAbsolute(item.cwd) ||
            fs.realpathSync(item.cwd) !== workspace
          )
            return;
          header = false;
        } else yield item;
      }
      if (!n) return;
    }
  } finally {
    fs.closeSync(fd);
  }
}
export function* archives(ctx) {
  const sm = ctx.sessionManager,
    dir = sm?.getSessionDir?.();
  if (!dir || !path.isAbsolute(dir)) return;
  const workspace = fs.realpathSync(ctx.cwd),
    active = sm.getSessionFile?.();
  const budget = { left: 512 * 1024 * 1024 };
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
    const file = path.join(dir, entry.name);
    if (active && path.resolve(active) === file) continue;
    yield messages(file, workspace, budget);
  }
}

export function bindHistory(s, ctx, guard) {
  const wanted = new Map(),
    iterations = new Set();
  const key = (i, tool, id) => `${i}:${tool}:${id}`;
  function collect(j) {
    for (const op of j?.operations || []) {
      if (op.fingerprint || op.isolated || !op.id || !Number.isInteger(op.iteration)) continue;
      const k = key(op.iteration, op.tool, op.id);
      iterations.add(op.iteration);
      if (wanted.has(k)) wanted.get(k).ambiguous = true;
      else wanted.set(k, { op });
    }
  }
  collect(s.pendingEffects);
  for (let q = s.quarantine; q; q = q.previous) collect(q.journal);
  if (!wanted.size) return;
  function scan(entries) {
    // Real session files are trees. Never pair across sibling branches. Older
    // getBranch views may expose the already ordered list without parent IDs.
    const lineage = new Map();
    let scope;
    const find = (tool, id) =>
      typeof id === 'string' && wanted.get(key(scope.i, tool, hash(id).slice(0, 16)));
    const call = (tool, id, input) => {
      const m = find(tool, id);
      if (!m) return;
      if (m.seen) m.ambiguous = true;
      m.seen = true;
      m.input = input;
    };
    const returned = (tool, id, result) => {
      const m = find(tool, id);
      if (!m) return;
      if (!m.seen || m.result) m.ambiguous = true;
      m.result = result;
    };
    for (const entry of entries) {
      const m = entry.message;
      if ('parentId' in entry) scope = lineage.get(entry.parentId);
      if (m?.role === 'user') {
        const text = typeof m.content === 'string' ? m.content : m.content?.[0]?.text;
        const tag = /^\[pi-loop ([\w-]+) (\d+)\](?:\s|$)/.exec(text);
        const i = tag?.[1] === s.id ? Number(tag[2]) : null;
        scope = iterations.has(i) ? { i } : null;
      } else if (scope && m?.role === 'assistant' && Array.isArray(m.content)) {
        const parents = new Set();
        scope = { i: scope.i, parents };
        for (const x of m.content)
          if (x.type === 'toolCall' && typeof x.id === 'string') {
            parents.add(key(scope.i, x.name, x.id));
            call(x.name, x.id, x.arguments);
          }
      } else if (scope && m?.role === 'toolResult' && typeof m.toolCallId === 'string') {
        const paired =
          scope.parents?.has(key(scope.i, m.toolName, m.toolCallId)) && typeof m.isError === 'boolean';
        if (paired)
          returned(m.toolName, m.toolCallId, m.isError || m.details?.exitCode ? 'error' : 'returned');
        else {
          const orphan = find(m.toolName, m.toolCallId);
          if (orphan) orphan.ambiguous = true;
        }
        const trace = m.nestedCalls;
        if (Array.isArray(trace?.calls))
          for (const x of trace.calls) {
            if (!paired || trace.complete !== true || !['ok', 'error'].includes(x.status)) {
              const orphan = find(x.name, x.id);
              if (orphan) orphan.ambiguous = true;
              continue;
            }
            call(x.name, x.id, x.arguments);
            returned(x.name, x.id, x.status === 'ok' ? 'returned' : 'error');
          }
      }
      if (scope && entry.id) lineage.set(entry.id, scope);
    }
  }
  try {
    scan(ctx.sessionManager?.getBranch?.() || []);
    if ([...wanted.values()].some((v) => !v.seen)) for (const entries of archives(ctx)) scan(entries);
  } catch {
    return;
  }
  for (const { op, ambiguous, input, result } of wanted.values()) {
    if (
      ambiguous ||
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      !result ||
      result !== op.result
    )
      continue;
    if (['bash', 'powershell'].includes(op.tool) && typeof input.command !== 'string') continue;
    if (op.tool === 'codemode' && typeof input.code !== 'string') continue;
    Object.assign(op, guard({ toolName: op.tool, input }, ctx.cwd));
    record(s, 'bound-guard', { id: op.id, target: op.fingerprint });
  }
}
