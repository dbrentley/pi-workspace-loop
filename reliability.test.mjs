import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { start, receipt, store, finish } from './core.mjs';
import { observe, journal, reconcileRead, executions } from './verification.mjs';
import {
  initWorkflow,
  validateTasks,
  finishWorkflow,
  selectTask,
  resumeWorkflow,
  flowGate,
  markSource,
} from './workflow.mjs';
import { amendGoal, retireIsolatedHold } from './steering.mjs';
import { projectLoopContext } from './context.mjs';
import { resultsText, proofCard } from './results.mjs';
import { webReport, browser } from './web.mjs';
import { parseReport } from './controller.mjs';

const item = (id = 'T1', dependsOn = [], name = 'calendar.txt') => ({
  id,
  dependsOn,
  outcome: `Create ${name}`,
  requirement: `The saved ${name} must contain July.`,
  acceptance: `Open ${name} and find July.`,
});
const text = (text) => ({ type: 'text', text });
const check = (r) => ({
  tool: r.name,
  match: r.body.trim().slice(0, 12),
  note: 'Inspected the output',
  id: r.digest,
});
const verified = (...reads) => ({
  task: 'T1',
  taskResult: 'verified',
  action: 'Saved the calendar',
  checks: reads.map(check),
});
const audit = (...reads) => ({ state: 'done', action: 'Rechecked the calendar', checks: reads.map(check) });
function fixture(t, goal = 'Create calendar.txt', tasks = [item()]) {
  const cwd = fs.mkdtempSync(path.join(tmpdir(), 'loop-regression-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (name, body) => fs.writeFileSync(path.join(cwd, name), body);
  const read = (file, opts = {}, body = fs.readFileSync(path.join(cwd, file), 'utf8')) =>
    receipt('read', { content: [text(body)] }, { path: file, ...opts }, cwd);
  write('notes.txt', 'ordinary fixture text');
  write('calendar.txt', 'July');
  const s = start(goal, null, null, cwd);
  s.workflow = {
    stage: 'execute',
    route: 'specified',
    reason: 'Fixture',
    sources: [],
    tasks: validateTasks(tasks),
    active: null,
  };
  selectTask(s.workflow);
  const step = (r, ...seen) => finishWorkflow(s, r, seen, { cwd, missing: new Set() });
  return { cwd, s, read, write, step };
}

test('02: unrelated notes, wrong content and a stale read cannot pass a named output or audit', (t) => {
  const { s, read, step, write } = fixture(t);
  const unrelated = read('notes.txt');
  step(verified(unrelated), unrelated);
  assert.equal(s.workflow.stage, 'execute');
  write('calendar.txt', 'June');
  let r = read('calendar.txt');
  step(verified(r), r);
  assert.equal(s.workflow.stage, 'execute');
  write('calendar.txt', 'July');
  r = read('calendar.txt');
  step(verified(r), r);
  assert.equal(s.workflow.stage, 'audit');
  step(audit(unrelated), unrelated);
  assert.equal(s.phase, 'active');
  write('calendar.txt', 'June');
  step(audit(r), r);
  assert.equal(s.phase, 'active');
  assert.equal(s.workflow.stage, 'execute');
});
test('02: supplied source binds the output even if the task omits it', (t) => {
  const { cwd, s, read, write, step } = fixture(t, 'Follow RULES.md');
  write('RULES.md', 'The saved calendar.txt must contain July.');
  s.workflow = initWorkflow(s, cwd);
  const source = read('RULES.md');
  markSource(s, { toolName: 'read', input: { path: 'RULES.md' } }, source, new Map(), cwd);
  step(
    {
      route: 'specified',
      reason: 'Defined',
      sources: [{ id: 'S1', summary: 'Save the result', match: 'The saved calendar.txt' }],
      tasks: [
        {
          ...item(),
          outcome: 'Deliver',
          requirement: 'Follow original request',
          acceptance: 'Inspect the result',
        },
      ],
    },
    source,
  );
  selectTask(s.workflow);
  const r = read('notes.txt');
  step(verified(r), r);
  assert.equal(s.workflow.stage, 'execute');
});
test('02: a partial read never discharges a whole-document requirement; verified ranges can', (t) => {
  const { s, read, write, cwd } = fixture(t, 'Read brief.txt');
  write('brief.txt', 'one\ntwo\n');
  const a = read('brief.txt', { limit: 1 }, 'one'),
    b = read('brief.txt', { offset: 2 }, 'two');
  assert.equal(observe(s, [a], cwd), false);
  assert.ok(observe(s, [a, b], cwd));
});
test('02: behavioral and subjective claims need more than inspection of notes', (t) => {
  for (const acceptance of [
    'After reopening the calendar, saved events are still present.',
    'The game is fun to watch.',
    'Browser interaction works and no console errors.',
    'XP is increasing.',
  ]) {
    const { s, read, step } = fixture(t, 'Deliver a working application', [
      { ...item(), outcome: 'Application', requirement: 'Behavior', acceptance },
    ]);
    const r = read('notes.txt');
    step(verified(r), r);
    assert.equal(s.workflow.stage, 'execute', acceptance);
  }
});
test('03/09: effective intent retires a canceled check without losing unrelated work or converting questions to tasks', (t) => {
  const { s, cwd } = fixture(t, 'Run obsolete.js. Read keep.md.', [
    { ...item(), outcome: 'Run obsolete.js' },
    item('T2', [], 'other.txt'),
  ]);
  amendGoal(s, 'Do not run obsolete.js. Inspect current status instead.', cwd);
  assert.ok(!s.requirements.some((v) => v.kind === 'run'));
  assert.ok(s.requirements.some((v) => v.path === 'keep.md'));
  assert.ok(!s.workflow.tasks.some((x) => x.id === 'T1' && ['todo', 'doing'].includes(x.state)));
  const before = s.workflow.tasks.map((x) => x.outcome);
  amendGoal(s, 'Where are we?', cwd);
  amendGoal(s, 'Keep the current colors.', cwd);
  assert.deepEqual(
    s.workflow.tasks.map((x) => x.outcome),
    before,
  );
  assert.equal(s.goalVersion, 3);
  assert.ok(!s.goal.includes('Run obsolete.js.'));
  assert.ok(s.originalGoal.includes('Run obsolete.js.'));
});
test('04: a steering message cannot end the historical dispatch; bound current tool payloads without orphaning calls', (t) => {
  const { s } = fixture(t),
    user = (content) => ({ role: 'user', content }),
    tag = (i) => `[pi-loop ${s.id} ${i}]`,
    steer = user('Change date format');
  const pair = (id) => [
    { role: 'assistant', content: [{ type: 'toolCall', id, name: 'read', arguments: { path: 'n' } }] },
    { role: 'toolResult', toolCallId: id, content: [text(id + 'x'.repeat(500000))] },
  ];
  const messages = [user(tag(1)), steer, ...pair('obsolete'), user(tag(2)), ...pair('fresh')];
  const out = projectLoopContext(messages, s, tag(2)).messages;
  assert.ok(out.includes(steer));
  assert.ok(!JSON.stringify(out).includes('obsolete'));
  assert.ok(JSON.stringify(out).length < 150000);
  assert.equal(
    out.filter((m) => m.role === 'assistant').length,
    out.filter((m) => m.role === 'toolResult').length,
  );
  assert.equal(messages.at(-1).content[0].text.length, 500005);
});
test('05: independently retire a chain of legacy isolated holds', (t) => {
  const { s } = fixture(t),
    a = { journal: { paths: [], operations: [{ tool: 'bash', result: 'returned', isolated: true }] } };
  s.quarantine = { ...a, previous: a };
  assert.ok(retireIsolatedHold(s));
  assert.ok(!s.quarantine);
});
test('07: thirty renamed unrelated receipts are not progress', (t) => {
  const { s, read, step, write } = fixture(t);
  for (let i = 0; i < 30; i++) {
    const p = `notes-${i}.txt`;
    write(p, 'same observations');
    const r = read(p);
    step({ ...verified(r), taskResult: 'working', remaining: 'Verify saved calendar' }, r);
  }
  assert.equal(s.phase, 'paused');
});
test('08: edit reopens the affected task and dependents, not independent evidence', (t) => {
  const { s, read, step, cwd } = fixture(t, 'Create calendar.txt', [item(), item('T2', ['T1']), item('T3')]);
  const r = read('calendar.txt');
  step(verified(r), r);
  selectTask(s.workflow);
  journal(
    s,
    'edit',
    { path: 'calendar.txt', edits: [{ oldText: 'July', newText: 'June' }] },
    cwd,
    [],
    'edit',
  );
  assert.equal(s.workflow.tasks[0].state, 'todo');
  assert.equal(s.workflow.tasks[1].state, 'todo');
  assert.ok(!s.workflow.active);
});
test('10/19: reject optional expansion and no-op dependency loops', (t) => {
  const { s, read, step } = fixture(t, 'Create calendar.txt', [item(), item('T2', ['T1'])]);
  const r = read('calendar.txt');
  step(verified(r), r);
  selectTask(s.workflow);
  step({ reason: 'Nice to have', addTasks: [item('T3')] });
  assert.equal(s.workflow.tasks.length, 2);
  for (let i = 0; i < 100; i++) {
    step({ reason: 'Wait again', waitFor: ['T1'] });
    selectTask(s.workflow);
  }
  assert.equal(s.phase, 'paused');
});
test('11/20: fixture arguments and exact suite members bind to distinct execution results', (t) => {
  const { cwd, write } = fixture(t);
  fs.mkdirSync(path.join(cwd, 'tests'));
  write('tests/a-one.test.cjs', '');
  write('tests/a-two.test.cjs', '');
  assert.deepEqual(executions('node tests/check.cjs data.js', cwd), ['tests/check.cjs']);
  assert.deepEqual(executions('node --test tests/a-*.test.cjs', cwd), [
    'tests/a-one.test.cjs',
    'tests/a-two.test.cjs',
  ]);
  assert.deepEqual(executions('node --test tests/z-*.test.cjs', cwd), []);
  const ids = ['one', 'two'].map(
    (n) =>
      receipt('bash', { content: [text('PASS')] }, { command: `node tests/${n}.cjs data.js` }, cwd).digest,
  );
  assert.notEqual(...ids);
});
test('12: durable intent/result history is append-only, redacted and atomic with checkpoint CAS', (t) => {
  const { s, cwd } = fixture(t);
  const db = store(cwd, path.join(cwd, 'state'));
  try {
    db.put(s);
    const stale = db.get();
    for (let i = 0; i < 66; i++) {
      journal(s, 'bash', { command: 'fixture secret-value' }, cwd, [], 'op' + i);
      db.put(s);
    }
    assert.throws(() => db.put(stale), /another window/);
    assert.equal(s.pendingEffects.operations.length, 66);
    const log = db.history(s.id, 100);
    assert.equal(log.filter((e) => e.kind === 'intent').length, 66);
    assert.ok(!JSON.stringify(log).includes('secret-value'));
  } finally {
    db.close();
  }
});
test('13: accept a single terminal object, not examples or trailing contradictions', () => {
  const obj = { state: 'done', action: 'quoted } and { and `code`' };
  assert.deepEqual(parseReport('Summary\n' + JSON.stringify(obj, null, 2)), obj);
  assert.throws(() => parseReport('{}\n{}'));
  assert.throws(() => parseReport('{}\nBut no.'));
});
test('15: neither spelling of completion can cross an interrupted write', (t) => {
  for (const legacy of [false, true]) {
    const { s, read, step, cwd } = fixture(t);
    journal(s, 'write', { path: 'other.txt', content: 'unknown' }, cwd, [], 'x');
    s.needsInspection = true;
    const r = read('calendar.txt');
    step(legacy ? audit(r) : verified(r), r);
    assert.equal(s.workflow.stage, 'execute');
    assert.ok(s.pendingEffects.paths.length);
  }
});
test('16: ENOENT before first creation differs from deletion of existing work', (t) => {
  const { s, cwd } = fixture(t);
  for (const file of ['new.txt', 'calendar.txt']) {
    journal(s, 'write', { path: file, content: 'unknown' }, cwd, [], 'x');
    const e = { toolName: 'read', input: { path: file }, isError: true, content: [text('ENOENT')] };
    reconcileRead(s, e, cwd);
    assert.equal(s.pendingEffects.paths.includes(file), file === 'calendar.txt');
  }
});
test('17: activation and verification both enforce dependency readiness', (t) => {
  const { s, read, step } = fixture(t, 'Create calendar.txt', [item(), item('T2', ['T1'])]);
  const f = s.workflow;
  const corrupt = () => {
    f.active = 'T2';
    f.tasks[0].state = 'todo';
    f.tasks[1].state = 'doing';
  };
  corrupt();
  selectTask(f);
  assert.equal(f.active, 'T1');
  corrupt();
  const r = read('calendar.txt');
  step({ ...verified(r), task: 'T2' }, r);
  assert.notEqual(f.tasks[1].state, 'verified');
});
test('18/22: preserve old milestones across repeated intake and show links and receipt-only proof', (t) => {
  const { s, step, read, cwd } = fixture(t);
  const r = read('calendar.txt');
  step(verified(r), r);
  for (const note of ['Use spec-a.md', 'Use spec-b.md']) {
    resumeWorkflow(s, note, cwd, false);
    amendGoal(s, note, cwd);
  }
  assert.match(resultsText(s, cwd), /previous|histor/i);
  assert.match(resultsText(s, cwd), /T1/);
  const card = proofCard(
    'Test',
    'Tested',
    [
      { tool: 'read', id: 'a', path: 'brief.txt' },
      { tool: 'bash', id: 'test-id' },
    ],
    cwd,
  );
  assert.match(card, /brief.txt/);
  assert.match(card, /test-id/);
});
test('20: exact URL wins over a shared quote; ambiguous quote-only reports are rejected', (t) => {
  const { cwd } = fixture(t),
    phrase = 'Registration opens Tuesday';
  const seen = ['a', 'b'].map((site, i) => ({
    ...receipt(browser + 'take_snapshot', { content: [text(phrase)] }, { pageId: i }, cwd),
    url: `https://${site}.invalid/`,
  }));
  const r = webReport('From https://b.invalid/\nSOURCE QUOTE: ' + phrase, seen, false);
  assert.notEqual(seen[0].digest, seen[1].digest);
  assert.equal(r.checks[0].id, seen[1].digest);
  const s = start('Answer online');
  delete r.checks[0].id;
  finish(s, r, seen);
  assert.notEqual(s.phase, 'complete');
});
test('21/23: reject forbidden local inputs and shell mutation in audit', (t) => {
  const { s, cwd } = fixture(t);
  s.workflow.stage = 'audit';
  assert.ok(flowGate(s, { toolName: 'bash', input: { command: 'npm run format' } }, new Map(), cwd));
  assert.throws(() => initWorkflow({ ...s, goal: 'Read brief.txt', webOnly: true }, cwd), /HTTPS/);
});
test('24: rejected reports cannot mutate obligations', (t) => {
  const { s, step } = fixture(t);
  const before = structuredClone(s.requirements);
  step({ ...verified(), requirements: [{ kind: 'run', path: 'unrequested.js' }] });
  assert.deepEqual(s.requirements, before);
  assert.equal(s.actions.length, 0);
});
