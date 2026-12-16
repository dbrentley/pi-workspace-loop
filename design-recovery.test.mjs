import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { begin, continueRun } from './commands.mjs';
import { journal, opaqueResult, reconcileRead, unresolved, duplicate } from './verification.mjs';
import { settleOperations } from './recovery.mjs';
import { policy } from './policy.mjs';
import { receipt } from './evidence.mjs';
function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rejected-design-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const s = begin('design', 'Design a small game', cwd, 0),
    file = s.design.file,
    body = 'Original rules.\nOriginal scoring.\n';
  const input = {
    path: file,
    edits: [
      { oldText: 'Original rules.', newText: 'New rules.' },
      { oldText: 'missing', newText: 'New scoring.' },
    ],
  };
  fs.writeFileSync(path.join(cwd, file), body);
  s.design.claimed = true;
  s.design.stage = 'revise';
  s.design.gap = 'Clarify scoring.';
  s.i = 11;
  journal(s, 'edit', input, cwd, [], 'failed');
  opaqueResult(
    s,
    {
      toolName: 'edit',
      toolCallId: 'failed',
      input,
      isError: true,
      content: [
        {
          type: 'text',
          text: 'Could not find edits[1] in DESIGN.md. The oldText must match exactly including all whitespace and newlines.',
        },
      ],
    },
    false,
    cwd,
  );
  const read = { toolName: 'read', input: { path: file }, content: [{ type: 'text', text: body }] };
  return { s, cwd, read, file, input, body };
}
test('legacy design mismatch is recovered only after full matching read, without accepting or replaying the edit', (t) => {
  const { s, cwd, read, file, input, body } = fixture(t);
  s.pendingEffects.review = s.pendingEffects.paths[0];
  s.phase = 'paused';
  s.needsInspection = true;
  s.inFlight = true;
  s.pid = 0;
  s.reason = 'Target DESIGN.md does not match the intended write.';
  const a = continueRun(JSON.parse(JSON.stringify(s)), '', cwd);
  assert.ok(unresolved(a));
  assert.ok(reconcileRead(a, read, cwd));
  assert.ok(!unresolved(a));
  assert.ok(!a.pendingEffects.review);
  assert.equal(a.design.stage, 'revise');
  assert.equal(a.design.gap, 'Clarify scoring.');
  assert.ok(duplicate(a, 'edit', input, cwd));
  assert.equal(fs.readFileSync(path.join(cwd, file), 'utf8'), body);
  const fresh = { path: file, edits: [{ oldText: 'Original scoring.', newText: 'New scoring.' }] };
  const gate = (toolName, input) =>
    policy(
      a,
      { toolName, input, toolCallId: 'repair' },
      { cwd },
      {
        version: 0,
        seen: [receipt('read', read, read.input, cwd)],
        batchCalls: 0,
        batchSize: 1,
        missing: new Set(),
      },
      [],
    ).reason;
  assert.ok(gate('write', { path: file, content: 'overwrite' }));
  assert.ok(!gate('edit', fresh));
  journal(a, 'edit', fresh, cwd, [], 'repair');
  fs.writeFileSync(path.join(cwd, file), body.replace('Original scoring', 'New scoring'));
  opaqueResult(a, { toolName: 'edit', toolCallId: 'repair', input: fresh, isError: false }, false, cwd);
  settleOperations(a);
  assert.ok(!unresolved(a));
});
test('rejected design edit recovery fails closed on drift, truncation, missing identity, ambiguous effects and unknown outcomes', (t) => {
  for (const kind of [
    'drift',
    'partial',
    'truncated',
    'pending',
    'unidentified',
    'ambiguous',
    'opaque',
    'unknown',
    'unclaimed',
    'not-mismatch',
  ]) {
    const { s, cwd, read, file } = fixture(t);
    const j = s.pendingEffects,
      op = j.files[0];
    if (kind === 'drift') fs.appendFileSync(path.join(cwd, file), 'user change');
    if (kind === 'partial') read.content[0].text = 'Original rules.';
    if (kind === 'truncated') read.details = { truncation: { truncated: true } };
    if (kind === 'pending') op.result = 'pending';
    if (kind === 'unidentified') delete op.id;
    if (kind === 'ambiguous') j.files.push({ ...op, result: 'pending' });
    if (kind === 'opaque') j.opaque = true;
    if (kind === 'unknown') op.before = 'unknown';
    if (kind === 'unclaimed') s.design.claimed = false;
    if (kind === 'not-mismatch') delete op.mismatch;
    reconcileRead(s, read, cwd);
    assert.ok(unresolved(s), kind);
  }
});
