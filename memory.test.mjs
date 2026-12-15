import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { begin } from './commands.mjs';
import { journal, opaqueResult } from './verification.mjs';
import { goalPrompt, settleGoal } from './goal.mjs';
import { receipt, version } from './evidence.mjs';
import { goalCard } from './results.mjs';
import { projectLoopContext } from './context.mjs';

function setup(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-memory-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = 'index.html',
    absolute = path.join(cwd, file);
  const s = begin('start', 'Update index.html. Old private instruction.', cwd, 0);
  const body = (n) => `function draw(){return ${n}}\nfunction purchase(){return 'unshared payload'}\n`;
  fs.writeFileSync(absolute, body(1));
  function change(n, isError = false) {
    const input = { path: file, content: body(n) },
      id = 'call' + ++s.i;
    journal(s, 'write', input, cwd, [], id);
    if (!isError) fs.writeFileSync(absolute, input.content);
    opaqueResult(s, { toolName: 'write', toolCallId: id, input, isError }, false, cwd);
    delete s.pendingEffects;
  }
  const read = () =>
    receipt(
      'read',
      { content: [{ type: 'text', text: fs.readFileSync(absolute, 'utf8') }] },
      { path: file },
      cwd,
    );
  const finish = (reverted = false) => {
    s.workflow.tasks[0].touched = [file];
    const ready = () =>
      settleGoal(s, { task: 'goal', seen: [read()], last: 'No code change needed or made.\nREADY' }, cwd);
    ready();
    if (!reverted) {
      assert.match(s.next, /Only static evidence/);
      assert.equal(s.workflow.stage, 'execute');
      ready();
    }
    assert.equal(s.workflow.stage, 'audit');
    settleGoal(
      s,
      { task: null, audit: true, seen: [read()], last: 'VERDICT_SHOULD_NOT_LEAK\nVERIFIED' },
      cwd,
    );
    assert.equal(s.phase, 'complete', s.next);
  };
  return { cwd, s, absolute, body, change, finish, read };
}
test('direct starts inherit matching navigation hints, never prior instructions, reads, claims, or authority', (t) => {
  const { s, cwd, change, finish, absolute, body } = setup(t);
  change(2);
  finish();
  const next = () => begin('start', 'Improve rendering.', cwd, 1, JSON.parse(JSON.stringify(s)));
  const b = next();
  const prompt = goalPrompt(b, {}, cwd);
  assert.match(prompt, /index\.html/);
  assert.match(prompt, /draw:1/);
  assert.match(prompt, /purchase:2/);
  assert.doesNotMatch(
    JSON.stringify(b),
    /Old private|VERDICT_SHOULD_NOT_LEAK|unshared payload|No code change/,
  );
  assert.deepEqual(b.workflow.tasks[0].proof, []);
  assert.deepEqual(b.workflow.tasks[0].touched, []);
  b.workflow.stage = 'audit';
  assert.doesNotMatch(goalPrompt(b, {}, cwd), /purchase:2/);
  b.workflow.stage = 'execute';
  fs.writeFileSync(absolute, body(3));
  assert.doesNotMatch(goalPrompt(b, {}, cwd), /purchase:2/);
  assert.doesNotMatch(goalPrompt(next(), {}, cwd), /purchase:2/);
  fs.writeFileSync(absolute, body(2));
  s.phase = 'stopped';
  assert.doesNotMatch(goalPrompt(next(), {}, cwd), /purchase:2/);
});
test('observed changes survive turns, ignore errors and no-ops, distinguish drift and reversions', (t) => {
  const { s, cwd, change, finish, absolute, body } = setup(t);
  change(2, true);
  change(1);
  assert.ok(!s.goalLoop.changes?.length);
  change(2);
  change(3);
  const card = () => goalCard(JSON.parse(JSON.stringify(s)), cwd, true);
  assert.match(goalPrompt(s, {}, cwd), /draw/);
  finish();
  assert.match(card(), /Modified index.html.*2 operations.*draw/);
  assert.match(card(), /Correction: this run changed files/);
  fs.writeFileSync(absolute, body(4));
  assert.match(card(), /changed since/i);
  const second = setup(t);
  second.change(2);
  second.change(1);
  second.finish(true);
  assert.match(goalCard(second.s, second.cwd, true), /reverted/i);
});
test('legacy direct proof seeds a bounded map without private paths, arguments, session IDs or stale targets', (t) => {
  const { s, cwd, finish, absolute } = setup(t);
  finish();
  const task = s.workflow.tasks[0];
  task.proof.push({
    kind: 'browser',
    browserFile: 'index.html',
    versions: { 'index.html': version('index.html', cwd) },
    session: 'old-session',
  });
  const files = [
    'check.mjs',
    '.env',
    'secrets.js',
    '.loop-tmp/preview.js',
    ...Array.from({ length: 25 }, (_, i) => `item${i}.js`),
  ];
  for (const file of files) {
    const f = path.join(cwd, file);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, 'function performCheck(){}');
    task.proof.push({
      kind: 'execution',
      runs: [file],
      arguments: ['never-include'],
      versions: { [file]: version(file, cwd) },
    });
  }
  const b = begin('start', 'Inspect the project.', cwd, 1, s);
  const text = goalPrompt(b, {}, cwd);
  assert.equal(b.workspaceMap.length, 16);
  assert.match(text, /browser entry/);
  assert.match(text, /check.mjs/);
  assert.doesNotMatch(JSON.stringify(b), /never-include|old-session|secrets.js|preview.js|\.env/);
  assert.ok(!begin('start', '--board Inspect project.', cwd, 1, s).workspaceMap);
  assert.ok(!begin('design', 'Describe project.', cwd, 1, s).workspaceMap);
  b.forbiddenPaths = ['index.html'];
  assert.doesNotMatch(goalPrompt(b, {}, cwd), /purchase:2/);
  fs.unlinkSync(absolute);
  assert.doesNotMatch(goalPrompt(begin('start', 'Check.', cwd, 2, b), {}, cwd), /purchase:2/);
});
test('wrong result paths, missing outcomes and superseded runs cannot manufacture changes', (t) => {
  const { s, cwd } = setup(t);
  const input = { path: 'index.html', content: 'new' };
  journal(s, 'write', input, cwd, [], 'call1');
  fs.writeFileSync(path.join(cwd, input.path), 'new');
  assert.ok(!s.goalLoop.changes);
  opaqueResult(
    s,
    { toolName: 'write', toolCallId: 'call1', input: { ...input, path: 'other.html' } },
    false,
    cwd,
  );
  assert.ok(!s.goalLoop.changes);
  journal(s, 'write', input, cwd, [], 'call2');
  fs.writeFileSync(path.join(cwd, input.path), 'other');
  opaqueResult(s, { toolName: 'write', toolCallId: 'call2', input });
  assert.ok(!s.goalLoop.changes);
});
test('direct continuation targets first uncovered lines instead of repeating current reads', (t) => {
  const { s, cwd } = setup(t);
  const r = receipt(
    'read',
    { content: [{ type: 'text', text: 'function draw(){return 1}' }] },
    { path: 'index.html', offset: 1, limit: 1 },
    cwd,
  );
  assert.match(goalPrompt(s, { seen: [r] }, cwd), /offset 2/);
});
test('compact managed Chrome snapshots without losing actions or treating evidence as live snapshots', () => {
  const s = begin('start', 'Check app.', process.cwd(), 0),
    tag = `[pi-loop ${s.id} 1]`;
  const batch = (id, args) => [
    { role: 'assistant', content: [{ type: 'toolCall', id, name: 'loop_tabs', arguments: args }] },
    {
      role: 'toolResult',
      toolName: 'loop_tabs',
      toolCallId: id,
      content: [
        {
          type: 'text',
          text:
            `Action ${id}\nCurrent snapshot:\n` +
            Array.from({ length: 100 }, (_, i) => `uid=${id}_${i} button "control ${i}"`).join('\n') +
            `\nuid=${id}_101 StaticText "Gold ${id}"`,
        },
      ],
    },
  ];
  const messages = [
    { role: 'user', content: tag },
    ...batch('1', { pageId: 7, uid: '1_1' }),
    ...batch('2', { pageId: 7 }),
  ];
  const out = projectLoopContext(messages, s, tag)?.messages || messages;
  assert.match(out[2].content[0].text, /Action 1[\s\S]*100 unchanged snapshot lines[\s\S]*Gold 1/);
  assert.deepEqual(out[4], messages[4]);
});
