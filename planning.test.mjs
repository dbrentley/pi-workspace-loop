import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { begin, revise } from './commands.mjs';
import { policy } from './policy.mjs';
import { designGate, designPrompt, finishDesign } from './design.mjs';
import { planGap } from './planning.mjs';
import { receipt } from './evidence.mjs';
import { missingSources } from './goal.mjs';

function project(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-loop-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const put = (p, v) => fs.writeFileSync(path.join(cwd, p), v);
  const read = (p) =>
    receipt(
      'read',
      { content: [{ type: 'text', text: fs.readFileSync(path.join(cwd, p), 'utf8') }] },
      { path: p },
      cwd,
    );
  put('brief.md', 'Export only active accounts.');
  put('accounts.js', 'function listAccounts() {}');
  return { cwd, read, put };
}
const body =
  '## Implementation brief\nExport active accounts.\n## Repository context\naccounts.js contains listAccounts.\n## Implementation approach\nFilter inactive records before formatting.\n## Verification\nAn inactive record never appears.';

test('plan is a reviewed artifact, never a board or application mutation; fresh repository inspection required', (t) => {
  const { cwd, put, read } = project(t);
  put('PLAN.md', 'keep');
  const s = begin('plan', '--from=brief.md', cwd, 0);
  assert.equal(s.design.file, 'PLAN-2.md');
  assert.ok(!s.workflow);
  assert.match(designPrompt(s), /TECHNICAL PLAN ONLY/);
  const file = s.design.file,
    write = { toolName: 'write', input: { path: file, content: body } };
  const repo = read('accounts.js'),
    brief = read('brief.md');
  assert.match(designGate(s, write, cwd, [brief]), /repository/);
  assert.match(designGate(s, write, cwd, [repo]), /authoritative/);
  assert.equal(designGate(s, write, cwd, [repo, brief]), undefined);
  put(file, body);
  s.design.claimed = true;
  s.i = 1;
  finishDesign(s, 'DRAFT: Active accounts only.', [read(file)], cwd);
  assert.equal(s.design.stage, 'review');
  assert.match(designGate(s, write, cwd, []), /read-only/);
  s.i++;
  finishDesign(s, 'READY: Verified.', [read(file), brief], cwd);
  assert.equal(s.phase, 'active');
  assert.match(s.next, /repository/);
  put('accounts.js', 'function allAccounts() {}');
  assert.match(planGap(s.design, [repo], cwd), /repository/);
  s.i++;
  finishDesign(
    s,
    'READY: Filtering and exclusions are covered.',
    [read(file), brief, read('accounts.js')],
    cwd,
  );
  assert.equal(s.phase, 'complete');
  assert.match(s.next, /\/loop start --from=PLAN-2.md/);
  const start = begin('start', '--from=PLAN-2.md', cwd, 1, s);
  assert.ok(start.goalLoop);
  assert.ok(!start.design);
  assert.equal(missingSources(start, [], cwd).length, 1);
  assert.deepEqual(missingSources(start, [read(file)], cwd), []);
});

test('short starts bind explicit briefs and tickets; no implicit last artifact or web research', (t) => {
  const { cwd, put } = project(t);
  put('DESIGN-3.md', body);
  for (const text of ['DESIGN-3.md', '--from=DESIGN-3.md', '--from="design brief.md"']) {
    const s = begin('start', text, cwd, 0);
    assert.match(s.goal, /^Implement/);
    assert.ok(s.goalLoop);
    assert.equal(s.workflow.sources.length, 1);
    assert.match(s.goal, /Do not commit/);
  }
  const ticket = begin('start', 'https://example.org/7', cwd, 0);
  assert.equal(ticket.workflow.stage, 'intake');
  assert.equal(ticket.workflow.sources[0].ref, 'https://example.org/7');
  assert.throws(() => begin('start', '', cwd, 0));
  assert.throws(() => begin('plan', '', cwd, 0));
  assert.throws(() => begin('plan', '--research something', cwd, 0));
  assert.throws(() => begin('plan', 'https://me:pass@example.org/task', cwd, 0));
  assert.equal(begin('start', '--from=brief.md Summarize only', cwd, 0).goal, 'Summarize only');
});

test('technical plan permits repository inspection and exact linked sources, not commands, other tabs, output redirects or public searches', (t) => {
  const { cwd, read } = project(t);
  const url = 'https://example.org/issue/7';
  const s = begin('plan', url, cwd, 0);
  const turn = {
    seen: [],
    pages: new Map([
      [1, url],
      [2, 'https://example.org/issue/8'],
    ]),
    localPages: new Map(),
    missing: new Set(),
  };
  const gate = (toolName, input) => policy(s, { toolName, input }, { cwd }, turn, []).reason;
  const open = 'mcp__chrome_devtools__new_page',
    snap = 'mcp__chrome_devtools__take_snapshot';
  for (const [name, input] of [
    ['ls', {}],
    ['read', { path: 'accounts.js' }],
    ['grep', { pattern: 'listAccounts' }],
    [open, { url }],
    [snap, { pageId: 1 }],
  ])
    assert.equal(gate(name, input), undefined, name);
  for (const [name, input] of [
    ['read', { path: '../outside' }],
    ['find', { path: '..' }],
    ['write', { path: 'accounts.js' }],
    ['bash', { command: 'npm test' }],
    ['codemode', { code: 'return 1' }],
    [open, { url: url + '#other' }],
    [snap, { pageId: 2 }],
    [snap, { pageId: 1, filePath: 'output.txt' }],
    ['mcp__search__search', { query: 'example' }],
  ])
    assert.ok(gate(name, input), name);
  const r = { name: snap, sourceKey: url, body: 'RootWebArea "Login"\nheading "Sign in"' };
  assert.match(planGap(s.design, [read('accounts.js'), r], cwd), /ticket/);
  r.body = 'RootWebArea "Issue" url="https://example.org/issue/8"\nStaticText "Other task"';
  assert.match(planGap(s.design, [read('accounts.js'), r], cwd), /ticket/);
  r.body = 'RootWebArea "Issue" url="' + url + '"\nStaticText "Export active accounts"';
  assert.equal(planGap(s.design, [read('accounts.js'), r], cwd), undefined);
  const revised = revise(s, 'Use https://example.org/issue/8 instead.', cwd);
  assert.equal(revised.design.plan.links.length, 1);
  assert.equal(revised.design.plan.links[0].ref, url.replace('7', '8'));
});
