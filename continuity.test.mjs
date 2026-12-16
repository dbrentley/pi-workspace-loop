import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { begin, continueRun } from './commands.mjs';
import { reviewStamp } from './design.mjs';
import { observeWork } from './continuity.mjs';
import { receipt } from './core.mjs';
import { settleTurn } from './settlement.mjs';
import { handoffReceipts, retained } from './supervisor.mjs';
import { reviewCoverage } from './quality.mjs';
import { designFindings, outstanding } from './completion.mjs';
const doc = `# Freight manifest\n## Requirements\nValidate shipment IDs.\n## Assumptions\nOffline processing.\n## Behavior\nReject duplicates.\n## Acceptance criteria\nReplay the same batch.\n## Out of scope\nShipping fees.\n`;
function fixture(t, mode = 'design') {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'continuity-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (file, body) => fs.writeFileSync(path.join(cwd, file), body);
  const s = begin(mode, 'Validate incoming shipments', cwd, 0);
  write('DESIGN.md', doc);
  if (s.design) s.design.claimed = true;
  const read = (file = 'DESIGN.md', offset, limit) => {
    const lines = fs.readFileSync(path.join(cwd, file), 'utf8').split('\n');
    const text = lines.slice((offset ?? 1) - 1, limit ? offset - 1 + limit : undefined).join('\n');
    return receipt('read', { content: [{ type: 'text', text }] }, { path: file, offset, limit }, cwd);
  };
  function step(last, seen = [], extra = {}) {
    s.i++;
    const turn = { last, seen, version: 0, task: s.workflow?.active, ...extra };
    settleTurn(s, turn, { cwd });
    return turn;
  }
  return { s, write, read, step, cwd };
}
test('a controller yield after distinct work is not a failed submission; unproductive alternation is bounded', (t) => {
  const { s, step, read } = fixture(t);
  for (let i = 1; i <= 8; i++) {
    step('', [read('DESIGN.md', i, 1)], { cutout: 'investigation' });
    assert.equal(s.phase, 'active', s.reason);
    assert.equal(s.stalls, 0);
    assert.doesNotMatch(s.next, /stage marker|QUOTE/);
  }
  for (let i = 0; i < 8 && s.phase === 'active'; i++)
    step('', [read('DESIGN.md', 1 + (i % 2), 1)], { cutout: i % 2 ? 'reads' : 'investigation' });
  assert.equal(s.phase, 'paused');
  assert.match(s.reason, /without new coverage/);
  assert.equal(s.design.stage, 'draft');
  assert.equal(s.evidence.length, 0);
});
test('rotating offsets, nonces and cutout labels cannot fake progress in direct work', (t) => {
  const { s, step, read } = fixture(t, 'start');
  for (let i = 0; i < 9 && s.phase === 'active'; i++)
    step('', [{ ...read('DESIGN.md', 1 + (i % 2), 1), digest: String(i) }], {
      cutout: i % 2 ? 'reads' : 'investigation',
    });
  assert.equal(s.phase, 'paused');
  assert.match(s.reason, /without progress/);
});
test('design verdicts bind observed reads, not quotes; conflicting outcomes cannot approve', (t) => {
  const { s, step, read, write } = fixture(t);
  step('DRAFT: Manifest behavior defined.', [read()]);
  step('READY: adequate\nGAP: missing conflict handling\nQUOTE: Reject duplicates.', [read()]);
  assert.equal(s.design.stage, 'review');
  step('GAP: Specify the handling of a partial duplicate batch.', [read()]);
  assert.equal(s.design.stage, 'revise');
  step('REVISED: resolved.', [read()]);
  assert.equal(s.design.stage, 'revise');
  write('DESIGN.md', doc.replace('Reject duplicates.', 'Reject the entire batch with a duplicate ID.'));
  step('REVISED: defined atomic rejection.', [read()]);
  assert.equal(s.design.stage, 'review');
  step('READY: replay and partial duplicate behavior are both checkable.', [read()]);
  assert.equal(s.phase, 'complete', s.next);
});
test('design review can span tool boundaries but never inherit the author’s inspections or drifted files', (t) => {
  const { s, step, read, write, cwd } = fixture(t);
  const draft = step('DRAFT: saved', [read()], { designStage: 'draft' });
  assert.ok(!handoffReceipts(s, draft));
  const review = step('', [read('DESIGN.md', 1, 5)], { designStage: 'review', cutout: 'investigation' });
  const bank = handoffReceipts(s, review);
  assert.equal(retained(s, bank, cwd).length, 1);
  assert.deepEqual(retained({ ...s, goalVersion: 1 }, bank, cwd), []);
  assert.deepEqual(retained({ ...s, design: { ...s.design, stage: 'revise' } }, bank, cwd), []);
  write('DESIGN.md', doc + 'extra');
  assert.deepEqual(retained(s, bank, cwd), []);
});
test('an arbitrary header is not inspection of the known edit region', (t) => {
  const { s, read, write, cwd } = fixture(t, 'start');
  write('shipping.py', '# manifest\n# stamp\nreject_duplicates()');
  s.workflow.tasks[0].touched = ['shipping.py'];
  const header = read('shipping.py', 1, 1);
  s.goalLoop.changes = [{ file: 'shipping.py', editLine: 3, after: header.versions['shipping.py'] }];
  assert.throws(() => reviewCoverage(s, [header], cwd), /shipping.py/);
  reviewCoverage(s, [read('shipping.py', 3, 1)], cwd);
});
test('independent source checks can precede reads; drift during fetch or missing reads cannot pass', (t) => {
  const { s, write, read, step, cwd } = fixture(t);
  const url = 'https://example.org/docs/ids';
  const body = doc + '## Sources\n' + url + ' — ID validation.\n';
  write('DESIGN.md', body);
  const page = { url, iteration: 1, digest: '1'.repeat(64) };
  s.design.research = { words: [], pages: [page] };
  step('DRAFT: rules.', [read()]);
  const stamp = reviewStamp(s, cwd);
  page.iteration = 2;
  step('', [], { cutout: 'investigation', reviewStamp: stamp });
  assert.equal(s.design.reviewChecks.checks.length, 1);
  step('READY: consistent.', [], { reviewStamp: stamp });
  assert.equal(s.phase, 'active');
  write('DESIGN.md', body + 'Correction.');
  page.iteration = 4;
  step('READY: consistent.', [read()], { reviewStamp: stamp });
  assert.equal(s.phase, 'active');
  assert.ok(!s.design.reviewChecks);
  step('READY: consistent.', [read()], { reviewStamp: reviewStamp(s, cwd) });
  assert.notEqual(s.phase, 'complete');
});
test('advisory progress survives serialization without storing content or granting acceptance', (t) => {
  const { s, read, cwd } = fixture(t);
  const r = read();
  const turn = {
    seen: [r],
    calculations: new Set(['101 509 *']),
    changedVersions: new Set(['source-stamp']),
  };
  assert.deepEqual(observeWork(s, turn, cwd), ['read', 'change', 'calculation']);
  const saved = JSON.stringify(s.continuity);
  assert.doesNotMatch(saved, /manifest|DESIGN|101 509|source-stamp/i);
  assert.equal(s.evidence.length, 0);
  const restored = structuredClone(s);
  assert.deepEqual(observeWork(restored, turn, cwd), []);
  restored.goalVersion = 1;
  assert.equal(observeWork(restored, turn, cwd).length, 3);
});
test('resume uses the claimed stage regardless of historical error wording; an inspection still takes precedence', (t) => {
  const { s, cwd } = fixture(t);
  s.phase = 'paused';
  s.inFlight = false;
  s.reason = 'Localized error, no protocol markers';
  s.design.research = { words: [], pages: [{ url: 'https://example.org/docs' }] };
  assert.ok(continueRun(s, '', cwd).design.readbackOnly);
  s.needsInspection = true;
  const held = continueRun(s, '', cwd);
  assert.ok(held.needsInspection);
  assert.ok(!held.design.readbackOnly);
});
test('product vocabulary and illustrative examples are not admissions of deferral', () => {
  assert.equal(outstanding('The provisional certificate expires after one day.'), false);
  assert.equal(outstanding('The service lists unfinished transfers.'), false);
  assert.equal(outstanding('The mandatory export is still unimplemented.'), true);
  assert.deepEqual(
    designFindings(
      doc.replace('Reject duplicates.', 'Example: a provisional record is an ordinary persisted status.'),
    ),
    [],
  );
});
