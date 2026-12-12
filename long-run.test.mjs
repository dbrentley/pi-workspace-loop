import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { start, store, reserve, receipt, halt, resume } from './core.mjs';
import { finishWorkflow, initWorkflow, markSource, selectTask, validateTasks } from './workflow.mjs';
import { journal, opaqueResult } from './verification.mjs';
import { amendGoal } from './steering.mjs';
import { projectLoopContext } from './context.mjs';
import { verifyTask, refreshEvidence } from './evidence.mjs';
import { settleOperations, replayReason, operationGuard } from './recovery.mjs';

function workspace(t) {
  const cwd = fs.mkdtempSync(path.join(tmpdir(), 'loop-long-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (p, v) => fs.writeFileSync(path.join(cwd, p), v);
  const read = (p) =>
    receipt(
      'read',
      { content: [{ type: 'text', text: fs.readFileSync(path.join(cwd, p), 'utf8') }] },
      { path: p },
      cwd,
    );
  return { cwd, write, read };
}
const check = (r) => ({ tool: r.name, id: r.digest, match: r.body.trim(), note: 'Checked actual artifact' });
const task = (id = 'T1') => ({
  id,
  dependsOn: [],
  requirement: 'Save analysis',
  outcome: 'Create analysis.csv',
  acceptance: 'Read analysis.csv',
});

test('500 dispatches with periodic snapshot reload and pause/resume preserve progress without a duration cap', (t) => {
  const { cwd, write, read } = workspace(t),
    root = path.join(cwd, 'state');
  let db = store(cwd, root);
  let s = start('Create analysis.csv', null, null, cwd);
  s.workflow = { stage: 'execute', sources: [], tasks: validateTasks([task()]) };
  selectTask(s.workflow);
  try {
    for (let i = 1; i <= 500; i++) {
      assert.ok(reserve(s));
      const body = `count,${i}`;
      write('analysis.csv', body);
      const r = read('analysis.csv');
      finishWorkflow(
        s,
        {
          task: 'T1',
          taskResult: i === 500 ? 'verified' : 'working',
          action: 'Added a row',
          remaining: 'Complete the analysis',
          checks: [check(r)],
        },
        [r],
        { cwd },
      );
      assert.equal(s.stalls, 0);
      db.put(s);
      if (i % 37 === 0) {
        halt(s, 'paused', 'Paused by user.');
        db.put(s);
        db.close();
        db = store(cwd, root);
        s = db.get();
        assert.equal(s.phase, 'paused');
        resume(s);
      }
    }
    const r = read('analysis.csv');
    finishWorkflow(s, { state: 'done', action: 'Checked final analysis', checks: [check(r)] }, [r], { cwd });
    db.put(s);
    assert.equal(db.get().phase, 'complete');
    assert.equal(db.history(s.id, 1000).filter((x) => x.kind === 'report').length, 501);
    assert.equal(s.actions.length, 8);
    assert.equal(s.evidence.length, 24);
  } finally {
    db.close();
  }
});
test('a long session with mid-turn steering does not send prior assistant responses back to the model', () => {
  const s = start('Analyze a local data set');
  const messages = [],
    user = (content) => ({ role: 'user', content });
  const marker = (i) => `[pi-loop ${s.id} ${i}]`;
  for (let i = 1; i <= 600; i++) {
    messages.push(user(marker(i)), user('Keep this requirement ' + i), {
      role: 'assistant',
      content: 'old-response-' + i + 'x'.repeat(4096),
    });
  }
  messages.push(user(marker(601)));
  const projected = projectLoopContext(messages, s, marker(601)).messages;
  assert.ok(JSON.stringify(projected).length < 80000);
  assert.ok(!projected.some((m) => m.role === 'assistant'));
  assert.equal(projected.at(-1).content, marker(601));
  assert.equal(messages.length, 1801);
});
test('before/after tool-result crash points persist distinct outcomes, fingerprint but not raw invocation', (t) => {
  const { cwd } = workspace(t);
  let db = store(cwd, path.join(cwd, 'db'));
  try {
    const e = {
      toolName: 'bash',
      toolCallId: 'tool-id',
      input: { command: 'node task.cjs sensitive-argument' },
    };
    const s = start('Check a fixture', null, null, cwd);
    journal(s, e.toolName, e.input, cwd, [], e.toolCallId, operationGuard(e, cwd));
    db.put(s);
    db.close();
    db = store(cwd, path.join(cwd, 'db'));
    const a = db.get();
    assert.equal(a.pendingEffects.operations[0].result, 'pending');
    assert.ok(opaqueResult(a, { ...e, isError: true }));
    db.put(a);
    const b = db.get();
    settleOperations(b);
    assert.equal(b.pendingEffects.operations[0].result, 'error');
    assert.ok(!JSON.stringify(b).includes('sensitive-argument'));
    assert.deepEqual(
      db.history(b.id).map((e) => e.kind),
      ['goal', 'intent', 'result'],
    );
    b.quarantine = { journal: b.pendingEffects };
    assert.ok(replayReason(b, e, cwd));
    assert.ok(replayReason(b, { ...e, input: { command: 'node ./task.cjs another-data-file' } }, cwd));
    assert.ok(!replayReason(b, { ...e, input: { command: 'pwd' } }, cwd));
  } finally {
    db.close();
  }
});
test('changed authoritative source returns to intake, preserving historical board rather than certifying the previous brief', (t) => {
  const { cwd, write, read } = workspace(t);
  write('BRIEF.md', 'Create analysis.csv');
  write('analysis.csv', 'count,500');
  const s = start('Follow BRIEF.md', null, null, cwd);
  s.workflow = initWorkflow(s, cwd);
  const doc = read('BRIEF.md');
  markSource(s, { toolName: 'read', input: { path: 'BRIEF.md' } }, doc, new Map(), cwd);
  finishWorkflow(
    s,
    {
      route: 'specified',
      reason: 'Direct output',
      sources: [{ id: 'S1', summary: 'Save analysis', match: doc.body }],
      tasks: [task()],
    },
    [doc],
    { cwd },
  );
  selectTask(s.workflow);
  const output = read('analysis.csv');
  finishWorkflow(
    s,
    { ...{ task: 'T1', taskResult: 'verified' }, action: 'Saved', checks: [check(output)] },
    [output],
    { cwd },
  );
  assert.equal(s.workflow.stage, 'audit');
  write('BRIEF.md', 'Create report.txt');
  finishWorkflow(s, { state: 'done', action: 'Done', checks: [check(output)] }, [output], { cwd });
  assert.equal(s.workflow.stage, 'intake');
  assert.equal(s.workflow.previousBoard[0].state, 'verified');
});
test('non-JS execution criterion tracks a Python runtime and leaves unrelated milestones alone', (t) => {
  const { cwd, write, read } = workspace(t);
  write('model.py', 'return 1');
  write('tests.py', 'check model');
  write('analysis.csv', 'count,500');
  const s = start('Analyze sales', null, null, cwd);
  s.workflow = {
    stage: 'execute',
    sources: [],
    tasks: validateTasks([
      {
        id: 'T1',
        dependsOn: [],
        requirement: 'Regression check',
        outcome: 'Correct totals',
        acceptance: 'Tests pass',
        inputs: ['model.py'],
        criteria: [{ kind: 'run', path: 'tests.py' }],
      },
      task('T2'),
    ]),
  };
  selectTask(s.workflow);
  const run = receipt(
    'bash',
    { content: [{ type: 'text', text: 'PASS 12 assertions' }] },
    { command: 'python3 tests.py' },
    cwd,
  );
  finishWorkflow(
    s,
    { task: 'T1', taskResult: 'verified', action: 'Regression passed', checks: [check(run)] },
    [run],
    { cwd },
  );
  selectTask(s.workflow);
  const r = read('analysis.csv');
  finishWorkflow(
    s,
    { task: 'T2', taskResult: 'verified', action: 'Saved analysis', checks: [check(r)] },
    [r],
    { cwd },
  );
  assert.equal(s.workflow.stage, 'audit');
  write('model.py', 'return 2');
  assert.ok(refreshEvidence(s, cwd));
  assert.deepEqual(
    s.workflow.tasks.map((t) => t.state),
    ['todo', 'verified'],
  );
});
test('browser evidence requires interaction and a separate console observation on the same page', (t) => {
  const { cwd } = workspace(t),
    s = start('Test a browser workflow');
  s.workflow = {
    tasks: validateTasks([
      {
        ...task(),
        outcome: 'Browser flow',
        requirement: 'Click to select',
        acceptance: 'Browser interaction works with no console errors.',
      },
    ]),
  };
  const snap = { kind: 'browser', page: 8, body: 'Selection shown' },
    console = { kind: 'console', page: 7, body: 'No messages found' };
  const verify = () => verifyTask(s, s.workflow.tasks[0], [snap, console], [snap, console], cwd);
  assert.throws(verify);
  snap.interacted = true;
  assert.throws(verify);
  console.page = 8;
  assert.doesNotThrow(verify);
});
test('increased measurements cannot be manufactured by reversing evidence or comparing different pages', (t) => {
  const { cwd } = workspace(t),
    s = start('Check progress');
  s.workflow = {
    tasks: validateTasks([
      { ...task(), outcome: 'Progress', requirement: 'Measure XP', acceptance: 'XP is increasing.' },
    ]),
  };
  const high = { kind: 'browser', page: 5, body: 'XP: 400' },
    low = { kind: 'browser', page: 5, body: 'XP: 300' };
  const verify = (seen) => verifyTask(s, s.workflow.tasks[0], [low, high], seen, cwd);
  assert.throws(() => verify([high, low]));
  high.page = 6;
  assert.throws(() => verify([low, high]));
  high.page = 5;
  assert.doesNotThrow(() => verify([low, high]));
});
test('a named replacement withdraws the old check without undoing other requirements', () => {
  const s = start('Run obsolete.js. Read guide.md.');
  s.workflow = {
    stage: 'execute',
    sources: [],
    tasks: validateTasks([{ ...task(), outcome: 'Run obsolete.js' }]),
  };
  selectTask(s.workflow);
  amendGoal(s, 'Run current.js instead of obsolete.js.');
  assert.deepEqual(s.requirements.map((x) => x.path).sort(), ['current.js', 'guide.md']);
  assert.deepEqual(s.forbiddenPaths, ['obsolete.js']);
  assert.equal(s.workflow.tasks.length, 1);
  assert.equal(s.workflow.tasks[0].outcome, 'Run current.js');
});
test('legacy proof without versions is kept as history for revalidation before final delivery', (t) => {
  const { cwd } = workspace(t),
    s = start('Deliver the analysis');
  const old = { ...task(), state: 'verified', proof: [{ id: 'old-id', path: 'analysis.csv', tool: 'read' }] };
  s.workflow = { stage: 'audit', tasks: [old], sources: [] };
  assert.ok(refreshEvidence(s, cwd));
  assert.equal(s.workflow.stage, 'execute');
  assert.equal(old.state, 'todo');
  assert.equal(old.previous.proof[0].id, 'old-id');
});
test('two independent operator requests survive, with no accidental reactivation of a canceled request', () => {
  const s = start('Develop offline');
  s.workflow = { stage: 'execute', sources: [], tasks: validateTasks([task()]) };
  selectTask(s.workflow);
  amendGoal(s, 'Also add a chart.');
  amendGoal(s, 'Also add a legend.');
  assert.equal(s.workflow.tasks.length, 3);
  amendGoal(s, 'Cancel T3.');
  selectTask(s.workflow);
  assert.equal(s.workflow.active, 'T2');
  assert.doesNotMatch(s.goal, /add a legend/i);
  assert.match(s.goal, /add a chart/i);
});
