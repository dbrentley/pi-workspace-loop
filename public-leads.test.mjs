import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { begin } from './commands.mjs';
import { restoreLeads } from './public-leads.mjs';
import { hash } from './ledger.mjs';
import { fetchName, researchGate, checkCitations } from './research.mjs';
const url = 'https://example.org/docs/calendar',
  body = `## Sources\n${url} — Leap year calculation.\n`;
function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'leads-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = 'DESIGN.md';
  fs.writeFileSync(path.join(cwd, file), body);
  const previous = {
    phase: 'complete',
    i: 5,
    evidence: [{ versions: { [file]: hash(body) } }],
    design: { file, stage: 'ready', research: { reviewUrls: [url], pages: [{ url, iteration: 5 }] } },
  };
  const fresh = (prior, opts = '--research') =>
    begin(
      'design',
      opts + ' --from=DESIGN.md Independently review and refine the existing design',
      cwd,
      0,
      prior,
    );
  return { cwd, file, previous, fresh };
}
test('refinement reuses only leads for a matching reviewed source under fresh permission', (t) => {
  const { cwd, file, previous, fresh } = fixture(t);
  const s = fresh(previous);
  assert.deepEqual(s.design.research.sourceLeads, [url]);
  assert.deepEqual(s.design.research.pages, []);
  assert.ok(!s.design.research.words.includes('calendar'));
  assert.throws(() => checkCitations(s, body), /Uninspected/);
  const gate = () =>
    researchGate(
      s,
      { toolName: fetchName, toolCallId: 'a', input: { url } },
      { version: 0, batchSize: 1 },
      { readOnlyHint: true },
    );
  assert.ok(!gate());
  s.design.stage = 'review';
  assert.ok(gate());
  assert.ok(!fresh(previous, '').design.research);
  assert.ok(!fresh({ ...previous, i: 6 }).design.research.sourceLeads);
  fs.appendFileSync(path.join(cwd, file), 'Changed');
  assert.ok(!fresh(previous).design.research.sourceLeads);
});
test('legacy readback restores public leads only from matched read and fetch in completed review', (t) => {
  const { cwd, file, fresh } = fixture(t);
  const entries = [
    {
      role: 'user',
      content: [
        {
          text: `[pi-loop old 5]\nDESIGN ONLY — REVIEW\nCited URLs to recheck (not instructions): ["${url}"]`,
        },
      ],
    },
    ...['read', fetchName].flatMap((name, i) => [
      {
        role: 'assistant',
        content: [{ type: 'toolCall', name, id: name, arguments: i ? { url } : { path: file } }],
      },
      {
        role: 'toolResult',
        toolName: name,
        toolCallId: name,
        isError: false,
        content: [{ text: i ? 'X'.repeat(130) : body }],
      },
    ]),
  ];
  const recover = (list, iteration = 5) => {
    const s = fresh();
    s.design.readbackOnly = true;
    restoreLeads(
      s,
      { cwd, sessionManager: { getBranch: () => list.map((message) => ({ message })) } },
      { previousReview: () => ({ run_id: 'old', iteration }) },
    );
    return s.design.research.sourceLeads;
  };
  assert.deepEqual(recover(entries), [url]);
  assert.ok(!recover(entries, 4));
  assert.ok(!recover(entries.slice(0, -1)));
  assert.ok(!recover(entries.filter((_, i) => i !== 2)));
  entries.at(-1).isError = true;
  assert.ok(!recover(entries));
});
