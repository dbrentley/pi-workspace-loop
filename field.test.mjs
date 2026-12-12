// Regression fixtures for the first long-running 2.0 upgrade. No live tools or user data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { start, hash, receipt, proofOf, pauseNotice } from './core.mjs';
import { validateTasks, selectTask, flowPrompt, finishWorkflow } from './workflow.mjs';
import { checkpointView, continueRun } from './commands.mjs';
import { pathToFileURL } from 'node:url';
import { refreshEvidence, verifyAudit, verifyTask } from './evidence.mjs';
import { policy } from './policy.mjs';
import * as recovery from './recovery.mjs';
import { nextLabel } from './results.mjs';

const workaround = 'Stop the Pi loop and check inventory in a normal session. Leave the game client open.';
const blocked = 'User input needed (agent report): ' + workaround;
const task = (n, dependsOn = []) => ({
  id: 'T' + n,
  dependsOn,
  requirement: 'Meet the trip contract',
  outcome: 'Verify route ' + n,
  acceptance: 'An offline fixture observes travel, reward and return to camp.',
});
const live = (n) => ({
  ...task(n),
  outcome: 'Check live inventory and leveling',
  requirement: 'Check runner',
  acceptance: 'Check inventory first and avoid duplicates.',
});
const check = (r) => ({ tool: r.name, id: r.digest, match: r.body, note: 'Verified route behavior' });
function setup(t, tasks = [task(1)]) {
  const cwd = fs.mkdtempSync(path.join(tmpdir(), 'loop-field-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const s = start('Deliver offline route handling', null, null, cwd);
  const f = (s.workflow = { stage: 'execute', sources: [], tasks: validateTasks(tasks), active: null });
  const write = (p, v) => fs.writeFileSync(path.join(cwd, p), v);
  write('route.cjs', 'verify travel');
  write('coverage.md', 'Travel, reward and return tested');
  const read = (p) =>
    receipt(
      'read',
      { content: [{ type: 'text', text: fs.readFileSync(path.join(cwd, p), 'utf8') }] },
      { path: p },
      cwd,
    );
  const run = () =>
    receipt(
      'bash',
      { content: [{ type: 'text', text: 'PASS travel reward and return' }] },
      { command: 'node route.cjs' },
      cwd,
      { files: ['coverage.md'] },
    );
  const step = (r, ...seen) =>
    finishWorkflow(s, { task: f.active, action: 'Verified the route', checks: seen.map(check), ...r }, seen, {
      cwd,
    });
  return { s, f, cwd, write, read, run, step };
}
function block(t, reason = blocked) {
  Object.assign(t, { state: 'blocked', blocker: reason });
}
function chain(t) {
  const a = setup(t, [
    live(27),
    live(24),
    task(2),
    ...Array.from({ length: 13 }, (_, i) => task(i + 3, ['T' + (i + 2)])),
    task(1),
  ]);
  a.f.tasks.slice(0, 2).forEach((v) => block(v));
  return a;
}

test('migration: exact legacy full-file receipts survive; unprovable behavior is a focused recheck, not a rebuild', (t) => {
  const { s, f, cwd, write } = setup(
    t,
    Array.from({ length: 27 }, (_, i) => task(i + 1)),
  );
  f.stage = 'audit';
  for (const v of f.tasks) {
    const name = v.id.toLowerCase() + '.txt',
      body = 'July';
    write(name, body);
    Object.assign(v, {
      state: 'verified',
      summary: 'Saved',
      outcome: 'Create ' + name,
      acceptance: name + ' contains July.',
      proof: [{ tool: 'read', path: name, id: hash(JSON.stringify(['read', name, [], body])).slice(0, 16) }],
    });
  }
  f.tasks[0].acceptance = task(1).acceptance;
  f.tasks[1].proof[0].id = 'unmatched';
  f.tasks[2].dependsOn = ['T1'];
  refreshEvidence(s, cwd);
  assert.equal(f.tasks.filter((v) => v.state === 'verified').length, 25);
  assert.equal(f.tasks[2].state, 'verified');
  assert.ok(f.tasks[2].proof[0].versions['t3.txt']);
  assert.equal(f.tasks[1].previous.proof[0].id, 'unmatched');
  assert.equal(f.stage, 'execute');
  selectTask(f);
  assert.match(flowPrompt(s), /recheck.*(?:not|before).*re(?:build|implement)/i);
  assert.throws(() => verifyAudit(s, [], [], cwd));
});

test('mixed unidentified hold: isolate 29 bounded outcomes, allow literal discovery and observations only', (t) => {
  const { s, cwd } = setup(t);
  const operations = Array.from({ length: 41 }, (_, i) => ({
    tool: i < 35 ? 'bash' : 'codemode',
    id: String(i),
    iteration: 520,
    result: i >= 22 && i < 29 ? 'error' : 'returned',
    isolated: i < 29,
  }));
  s.quarantine = { journal: { opaque: true, paths: [], operations } };
  const resumed = continueRun({ ...s, inFlight: false, phase: 'paused' }, '', cwd);
  assert.equal(resumed.quarantine.journal.operations.length, 12);
  assert.equal(resumed.recoveryHistory[0].journal.operations.length, 29);
  const tool = 'mcp__project__get_status';
  const gate = (code) =>
    policy(
      resumed,
      { toolName: 'codemode', input: { code } },
      { cwd },
      { localPages: new Map(), pages: new Map() },
      [{ name: tool, annotations: { readOnlyHint: true } }],
    );
  for (const code of ['return await api("mcp__project")', 'return await tools.' + tool + '({"id":1})']) {
    assert.ok(!gate(code).reason && !gate(code).mutating, code);
  }
  for (const code of [
    'return await api("x"); await tools.change({})',
    'return await tools.mcp__project__start({})',
    'return await tools.' + tool + '({"filePath":"out"})',
    'return await tools.' + tool + '({"id":tools.change({})})',
  ])
    assert.ok(gate(code).reason, code);
  assert.ok(recovery.replayReason(resumed, { toolName: 'bash', input: { command: 'node change.js' } }, cwd));
  assert.ok(!recovery.replayReason(resumed, { toolName: 'bash', input: { command: 'pwd' } }, cwd));
  const code = `return await tools.${tool}({"id":7})`;
  const exact = recovery.operationGuard({ toolName: 'codemode', input: { code } }, cwd);
  resumed.quarantine.journal.operations.push({ tool: 'codemode', result: 'pending', ...exact });
  assert.ok(gate(code).reason, 'a new read-only hint cannot release the exact uncertain call');
  assert.equal(s.quarantine.journal.operations.length, 41);
});

test('legacy session binding requires a unique matching run, iteration, tool and call ID; no raw command saved', (t) => {
  const { s, cwd } = setup(t);
  const op = { tool: 'bash', iteration: 520, result: 'returned', id: hash('old').slice(0, 16) };
  s.quarantine = { journal: { operations: [op] } };
  const branch = [
    { message: { role: 'user', content: `[pi-loop ${s.id} 520]` } },
    {
      message: {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'old', name: 'bash', arguments: { command: 'node change.js private' } },
        ],
      },
    },
    { message: { role: 'toolResult', toolName: 'bash', toolCallId: 'old', isError: false } },
  ];
  const bind = (b) => recovery.bindLegacyGuards(s, { cwd, sessionManager: { getBranch: () => b } });
  bind(branch.slice(1));
  bind([...branch, ...branch]);
  assert.ok(!op.fingerprint);
  bind(branch);
  assert.ok(op.fingerprint);
  assert.doesNotMatch(JSON.stringify(s), /private/);
  const guard = (command) => recovery.replayReason(s, { toolName: 'bash', input: { command } }, cwd);
  assert.ok(guard('node change.js other'));
  assert.ok(!guard('node different.js'));
});

test('task-local prompts and reports reject another task’s workaround without losing the last useful step', (t) => {
  const { s, f, step, run } = chain(t);
  selectTask(f);
  const remaining = 'Observe reward attribution after the return trip.';
  step({ taskResult: 'working', remaining }, run());
  s.actions.push(workaround);
  assert.doesNotMatch(flowPrompt(s), /normal session|Leave the game client/);
  step({ taskResult: 'blocked', next: workaround });
  assert.equal(f.tasks[2].state, 'doing');
  assert.ok(s.next.includes(remaining));
  assert.doesNotMatch(flowPrompt(s), /normal session/);
  step({ taskResult: 'blocked', next: 'Need live inventory and leveling before proceeding.' });
  assert.equal(f.tasks[2].state, 'doing');
  step({ taskResult: 'blocked', next: 'Need permission to inspect the private route contract.' });
  assert.equal(f.tasks[2].state, 'blocked');
});

test('exhaustion reassesses an unsupported root once, rather than pausing or replaying unrelated live tasks', (t) => {
  const { s, f, step, run } = chain(t);
  block(f.tasks[2]);
  selectTask(f);
  step({ taskResult: 'verified' }, run());
  assert.equal(s.phase, 'active');
  selectTask(f);
  assert.equal(f.active, 'T2');
  assert.equal(f.tasks[0].state, 'blocked');
  assert.match(s.next, /T2/);
  assert.doesNotMatch(s.next, /inventory/);
});

test('permission pause and plain resume identify the actual dependency root and 13 downstream tasks', (t) => {
  const { s, f, cwd, step, run } = chain(t);
  for (const v of f.tasks.slice(0, 3)) block(v, 'Permission/input needed: private ' + v.id + ' contract');
  selectTask(f);
  step({ taskResult: 'verified' }, run());
  assert.equal(s.phase, 'paused');
  for (const msg of [s.reason, s.next, nextLabel(s), pauseNotice(s)]) {
    assert.match(msg, /T2\b.*13/);
    assert.doesNotMatch(msg, /T27|T24/);
  }
  assert.match(pauseNotice(s), /\/loop resume/);
  const r = continueRun(s, '', cwd);
  selectTask(r.workflow);
  assert.equal(r.workflow.active, 'T2');
  assert.equal(r.workflow.tasks[0].state, 'blocked');
  assert.equal(r.workflow.tasks[1].state, 'blocked');
});

test('shared documentation is rechecked at audit, not a runtime invalidation; actual script and explicit inputs still invalidate', (t) => {
  for (const explicit of [false, true]) {
    const { s, f, step, run, write, read, cwd } = setup(t, [
      { ...task(1), inputs: explicit ? ['coverage.md'] : [] },
      task(2, ['T1']),
    ]);
    selectTask(f);
    step({ taskResult: 'verified' }, run(), read('coverage.md'));
    selectTask(f);
    write('coverage.md', 'Other material');
    refreshEvidence(s, cwd);
    assert.equal(f.tasks[0].state, explicit ? 'todo' : 'verified');
    if (explicit) continue;
    assert.equal(f.active, 'T2');
    step({ taskResult: 'verified' }, run());
    const hits = [read('route.cjs')];
    assert.throws(() => verifyAudit(s, hits, hits, cwd), /coverage\.md/);
    const unrelated = [...hits, read('coverage.md')];
    assert.throws(
      () => verifyAudit(s, unrelated, unrelated, cwd, [{}, { note: 'T1', match: 'Other material' }]),
      /T1/,
    );
    write('coverage.md', 'New travel reward and return passage');
    const fresh = [...hits, read('coverage.md')];
    assert.doesNotThrow(() =>
      verifyAudit(s, fresh, fresh, cwd, [{}, { note: 'T1', match: 'travel reward and return' }]),
    );
    write('route.cjs', 'new runtime');
    refreshEvidence(s, cwd);
    assert.deepEqual(
      f.tasks.map((v) => v.state),
      ['todo', 'todo'],
    );
  }
});

test('a 2.0 paused snapshot targets the critical path, not the first unrelated workaround', (t) => {
  const { s, f, cwd } = chain(t);
  block(f.tasks[2]);
  f.tasks.pop();
  Object.assign(s, {
    phase: 'paused',
    inFlight: false,
    reason: 'No runnable tasks: T27: ' + workaround,
    next: 'none',
  });
  const view = checkpointView(structuredClone(s));
  assert.match(pauseNotice(view), /T2 .*13/);
  assert.doesNotMatch(pauseNotice(view), /Stop the Pi loop/);
  const r = continueRun(s, '', cwd);
  selectTask(r.workflow);
  assert.equal(r.workflow.active, 'T2');
  assert.equal(r.workflow.tasks.filter((x) => x.state === 'blocked').length, 2);
  assert.doesNotMatch(flowPrompt(r), /inventory|normal session/);
});

test('direct Markdown test arguments and named deliverables are not incidental citations', (t) => {
  for (const argument of [true, false]) {
    const v = task(1);
    if (!argument) v.outcome = 'Update coverage.md';
    const { s, f, cwd, read, step } = setup(t, [v]);
    selectTask(f);
    const exec = receipt(
      'bash',
      { content: [{ type: 'text', text: 'PASS travel reward' }] },
      { command: 'node route.cjs' + (argument ? ' coverage.md' : '') },
      cwd,
      { files: ['coverage.md'] },
    );
    step({ taskResult: 'verified' }, exec, read('coverage.md'));
    assert.equal(f.tasks[0].state, 'verified');
    assert.ok(refreshEvidence(s, cwd, 'coverage.md'));
  }
});

test('an uncited Markdown input in a 2.0 test snapshot stays a dependency when its role is unknown', (t) => {
  const { s, f, cwd, run } = setup(t);
  const v = f.tasks[0];
  Object.assign(v, {
    state: 'verified',
    verifiedCriteria: [],
    proof: [proofOf(run(), 'Travel passed', v.id)],
  });
  refreshEvidence(s, cwd);
  assert.equal(v.state, 'verified');
  assert.ok(refreshEvidence(s, cwd, 'coverage.md'));
});

test('a focused legacy recheck permits fresh local browser checks but not blind changes or shell replay', (t) => {
  const { s, f, cwd, write } = setup(t);
  write('app.html', '<title>App</title>');
  Object.assign(f.tasks[0], { state: 'verified', proof: [{ id: 'old', tool: 'read', path: 'app.html' }] });
  refreshEvidence(s, cwd);
  selectTask(f);
  const gate = (toolName, input) =>
    policy(
      s,
      { toolName, input },
      { cwd },
      { pages: new Map(), localPages: new Map(), missing: new Set(), seen: [] },
      [],
    );
  assert.ok(gate('write', { path: 'app.html', content: 'new' }).reason);
  assert.ok(gate('bash', { command: 'node change.js' }).reason);
  assert.ok(
    !gate('mcp__chrome_devtools__new_page', { url: pathToFileURL(path.join(cwd, 'app.html')).href }).reason,
  );
});

test('prose-only fixture checks require a relevant execution and record its actual receipt; notes alone fail', (t) => {
  const { s, f, run, read, cwd } = setup(t);
  const v = f.tasks[0],
    note = read('coverage.md'),
    exec = run();
  assert.throws(() => verifyTask(s, v, [note], [note], cwd), /test|execution/);
  const result = verifyTask(s, v, [exec, note], [exec, note], cwd);
  assert.deepEqual(result.criteria.find((c) => c.kind === 'execution').receipts, [exec.digest]);
  Object.assign(v, {
    state: 'verified',
    verifiedCriteria: [],
    proof: [proofOf(exec, 'Travel passed', v.id)],
  });
  refreshEvidence(s, cwd);
  assert.equal(v.state, 'verified');
  assert.deepEqual(v.verifiedCriteria.find((c) => c.kind === 'execution').receipts, [exec.digest]);
  Object.assign(v, { verifiedCriteria: [], proof: [proofOf(note, 'Travel planned', v.id)] });
  refreshEvidence(s, cwd);
  assert.notEqual(v.state, 'verified');
});
