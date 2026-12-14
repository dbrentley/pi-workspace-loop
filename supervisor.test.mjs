import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { start, hash } from './core.mjs';
import { bindLegacyGuards, replayReason, recoverable } from './recovery.mjs';
import { routeAfter, retained, handoffReceipts } from './supervisor.mjs';
import { receipt, resolveChecks } from './evidence.mjs';
import { projectLoopContext } from './context.mjs';

function migrated(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'loop-sessions-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const s = start('Verify offline results', null, null, cwd);
  const ctx = {
    cwd,
    sessionManager: {
      getBranch: () => [],
      getSessionDir: () => cwd,
      getSessionFile: () => path.join(cwd, 'current.jsonl'),
    },
  };
  const holds = ['outer', 'child'].map((id, i) => ({
    id: hash(id).slice(0, 16),
    tool: i ? 'bash' : 'codemode',
    iteration: 520,
    result: 'returned',
  }));
  s.quarantine = { journal: { operations: holds, paths: [] } };
  const message = (message) => ({ type: 'message', message });
  const header = { type: 'session', id: 'older', cwd };
  const input = { command: 'node sync.js private-argument' };
  const log = [
    header,
    message({ role: 'user', content: `[pi-loop ${s.id} 520]\nTask` }),
    message({
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'outer', name: 'codemode', arguments: { code: 'opaque example' } }],
    }),
    message({
      role: 'toolResult',
      toolName: 'codemode',
      toolCallId: 'outer',
      isError: false,
      nestedCalls: { complete: true, calls: [{ name: 'bash', id: 'child', arguments: input, status: 'ok' }] },
    }),
  ];
  const save = (file, rows = log) =>
    writeFileSync(path.join(cwd, file), rows.map((o) => JSON.stringify(o)).join('\n') + '\n');
  const denied = (command) => !!replayReason(s, { toolName: 'bash', input: { command } }, cwd);
  return { s, ctx, save, holds, log, denied };
}
test('a fresh session rebinds legacy nested and direct calls but never releases exact risky operations', (t) => {
  const { s, ctx, save, holds, log, denied } = migrated(t);
  save('old.jsonl');
  assert.ok(denied('git status --short'));
  bindLegacyGuards(s, ctx);
  assert.ok(holds.every((x) => x.fingerprint));
  assert.ok(!denied('git status --short'));
  assert.ok(denied('node sync.js other'));
  assert.ok(denied('node sync.js private-argument'));
  assert.doesNotMatch(JSON.stringify(s), /private-argument|opaque example/);
  assert.equal(s.events.filter((e) => e.kind === 'bound-guard').length, 2);
  assert.equal(s.quarantine.journal.operations.length, 2);
});
test('incomplete, conflicting, foreign or ambiguous archived evidence leaves the old shell guard in force', (t) => {
  for (const cause of [
    'truncated',
    'wrong result',
    'duplicate',
    'foreign workspace',
    'wrong run',
    'partial trace',
    'unrelated iteration',
    'different parent',
    'sibling',
    'missing status',
  ]) {
    const { s, ctx, save, log, denied } = migrated(t);
    const end = log.at(-1).message;
    if (cause === 'truncated') log.pop();
    if (cause === 'wrong result') end.nestedCalls.calls[0].status = 'error';
    if (cause === 'duplicate') save('duplicate.jsonl');
    if (cause === 'foreign workspace') log[0].cwd = path.dirname(ctx.cwd);
    if (cause === 'wrong run') log[1].message.content = '[pi-loop other 520]';
    if (cause === 'unrelated iteration') log[1].message.content = `[pi-loop ${s.id} 519]`;
    if (cause === 'partial trace') end.nestedCalls.complete = false;
    if (cause === 'different parent') end.toolCallId = 'another';
    if (cause === 'missing status') delete end.isError;
    if (cause === 'sibling') {
      log.forEach((entry, i) => {
        entry.id = 'entry' + i;
        entry.parentId = 'entry' + (i - 1);
      });
      log.at(-1).parentId = log[1].id;
    }
    save('old.jsonl');
    bindLegacyGuards(s, ctx);
    assert.ok(denied('git status --short'), cause);
  }
});
test('bounded route transitions distinguish repeated attempts from unrelated restrictions and observations', () => {
  const events = [
    { kind: 'offline', key: 'first' },
    { kind: 'offline', key: 'second' },
    { kind: 'replay', key: 'first' },
    { kind: 'observation' },
  ];
  let explored = 0;
  function check(previous, last, flat, depth) {
    if (depth === 0) return;
    for (const event of events) {
      const actual = routeAfter(previous, event);
      const observation = event.kind === 'observation';
      const expected = observation ? null : event === last ? event.kind : flat === 5 ? 'unproductive' : null;
      assert.equal(actual.cut ?? null, expected);
      explored++;
      if (!actual.cut) check(actual, event, observation ? 0 : flat + 1, depth - 1);
    }
  }
  check(undefined, null, 0, 7);
  assert.ok(explored > 1000);
});
test('provably isolated failures need no transcript, but no other failure joins that path', () => {
  const isolated = { tool: 'bash', isolated: true, result: 'error' };
  const check = (ops, lostUncertain = false) =>
    recoverable({ pendingEffects: { opaque: true, operations: ops, lostUncertain } }, {});
  assert.ok(check([isolated]));
  for (const op of [
    { tool: 'bash', result: 'returned' },
    { ...isolated, result: 'pending' },
    { ...isolated, tool: 'another' },
  ])
    assert.equal(check([isolated, op]), null);
  assert.equal(check([isolated], true), null);
});
test('native IDs select even short measurements; explicit citations, task/revision and versions cannot be bypassed', (t) => {
  const { s, ctx } = migrated(t);
  const { cwd } = ctx;
  const put = (body) => writeFileSync(path.join(cwd, 'readme.txt'), body);
  put('42');
  const r = receipt('read', { content: [{ type: 'text', text: '42' }] }, { path: 'readme.txt' }, cwd);
  const checks = [{ id: r.digest, tool: 'read' }];
  assert.deepEqual(resolveChecks(checks, [r], cwd, true), [r]);
  assert.throws(() => resolveChecks(checks, [r], cwd));
  assert.throws(() => resolveChecks([{ ...checks[0], match: 'wrong' }], [r], cwd, true));
  const task = { id: 'T1', state: 'doing', remaining: 'check result' };
  s.workflow = { stage: 'execute', tasks: [task], active: 'T1' };
  const cache = handoffReceipts(s, { version: 0, task: 'T1', seen: [r], native: true });
  assert.equal(retained(s, cache, cwd).length, 1);
  assert.equal(retained({ ...s, goalVersion: 1 }, cache, cwd).length, 0);
  s.workflow.active = 'T2';
  assert.equal(retained(s, cache, cwd).length, 0);
  s.workflow.active = 'T1';
  put('43');
  assert.equal(retained(s, cache, cwd).length, 0);
  assert.throws(() => resolveChecks(checks, [r], cwd, true));
});
test('Ada 172: older repeated controls collapse without losing changed HUD values, receipts or latest UIDs', () => {
  const s = start('Review controls');
  const tag = `[pi-loop ${s.id} 1]`;
  const name = 'mcp__chrome__take_snapshot';
  const batch = (id, pageId) => [
    { role: 'assistant', content: [{ type: 'toolCall', name, id, arguments: { pageId } }] },
    {
      role: 'toolResult',
      toolName: name,
      toolCallId: id,
      content: [
        {
          type: 'text',
          text:
            Array.from({ length: 100 }, (_, i) => `uid=${id}_${i} button "Control ${i}"`).join('\n') +
            `\nuid=${id}_101 StaticText "Funds ${id}"\n[Loop receipt ${id}]`,
        },
      ],
    },
  ];
  const messages = [{ role: 'user', content: tag }, ...batch('11', 5), ...batch('12', 7), ...batch('13', 5)];
  const original = structuredClone(messages);
  const out = projectLoopContext(messages, s, tag).messages;
  assert.equal(out.length, 7);
  assert.deepEqual(out.slice(3), original.slice(3));
  assert.deepEqual(messages, original);
  assert.match(out[2].content[0].text, /100 unchanged snapshot lines[\s\S]*Funds 11[\s\S]*receipt 11/);
  assert.ok(out[2].content[0].text.length < 200);
});

test('a large excerpt preserves an actual separate receipt rather than requiring a repeat read', () => {
  const s = start('Read log'),
    tag = `[pi-loop ${s.id} 1]`;
  const messages = [
    { role: 'user', content: tag },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'a', name: 'read', arguments: { path: 'log' } }] },
    {
      role: 'toolResult',
      toolCallId: 'a',
      toolName: 'read',
      content: [
        { type: 'text', text: 'z'.repeat(50000) },
        { type: 'text', text: '[Loop receipt 0123456789abcdef from read. Use ID in evidence.]' },
      ],
    },
  ];
  const out = projectLoopContext(messages, s, tag, 16000, true).messages;
  assert.equal(out.length, 3);
  assert.match(out[2].content[0].text, /context excerpt[\s\S]*Loop receipt 0123456789abcdef/);
});
test('context trims older mixed reads by actual overlapping line content without inventing a receipt', () => {
  const s = start('Inspect logs');
  const tag = `[pi-loop ${s.id} 1]`;
  const lines = Array.from({ length: 100 }, (_, i) => `line ${i}: ` + 'x'.repeat(70));
  const batch = (id, path, offset, text) => [
    {
      role: 'assistant',
      content: [{ type: 'toolCall', id, name: 'read', arguments: { path, offset, limit: 85 } }],
    },
    { role: 'toolResult', toolName: 'read', toolCallId: id, content: [{ type: 'text', text }] },
  ];
  const a = lines.slice(0, 85).join('\n').replace('line 57:', 'old line:'),
    b = lines.slice(10, 95).join('\n');
  const messages = [
    { role: 'user', content: tag },
    ...batch('a', 'log', 1, a),
    ...batch('c', 'other', 1, a),
    ...batch('b', 'log', 11, b),
  ];
  const out = projectLoopContext(messages, s, tag)?.messages || messages;
  assert.ok(out[2].content[0].text.length < a.length / 3);
  assert.match(out[2].content[0].text, /line 0:[\s\S]*old line:/);
  assert.equal(out[4].content[0].text, a);
  assert.equal(out[6].content[0].text, b);
  assert.equal(messages[2].content[0].text, a);
  assert.doesNotMatch(JSON.stringify(out), /Loop receipt/);
});
test('context keeps one copy of an identical read, preserving the latest text and original transcript', () => {
  const s = start('read');
  s.workflow = {
    stage: 'execute',
    active: 'T1',
    tasks: [{ id: 'T1', state: 'doing', acceptance: 'Read offline' }],
  };
  const tag = `[pi-loop ${s.id} 1]`,
    body = 'A'.repeat(9100) + '\n[Loop receipt 0123456789abcdef from read. Cite this id]';
  const batch = (id) => [
    { role: 'assistant', content: [{ type: 'toolCall', id, name: 'read', arguments: { path: 'log.md' } }] },
    { role: 'toolResult', toolName: 'read', toolCallId: id, content: [{ type: 'text', text: body }] },
  ];
  const messages = [{ role: 'user', content: tag }, ...batch('a'), ...batch('b'), ...batch('c')];
  const out = projectLoopContext(messages, s, tag)?.messages || messages;
  assert.equal(out.at(-1).content[0].text, body);
  assert.equal(messages[2].content[0].text, body);
  assert.equal(out.filter((x) => x.role === 'toolResult').length, 3);
  assert.ok(JSON.stringify(out).length < 11500);
});
