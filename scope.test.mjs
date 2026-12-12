import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { start, hash, receipt, proofOf } from './core.mjs';
import { continueRun } from './commands.mjs';
import { refreshEvidence, version } from './evidence.mjs';
import { projectLoopContext } from './context.mjs';
import { searchOnly } from './heal.mjs';
import { iterationPrompt } from './prompts.mjs';
import { flowPrompt, refreshSources, sourcesFor, selectTask, finishWorkflow } from './workflow.mjs';
import { policy } from './policy.mjs';
import { operationGuard, settleOperations, codeObservation } from './recovery.mjs';
import { invocation, localPath } from './execution.mjs';

const goal =
  'Follow SPEC.md. Inspect existing work and JOURNAL.md first. Keep JOURNAL.md current with tested features and remaining work. Never publish.';
const live =
  'Start the live worker now. Check inventory first. Keep development tests offline. Do not deploy.';
function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(tmpdir(), 'loop-scope-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (file, text) => fs.writeFileSync(path.join(cwd, file), text);
  write('SPEC.md', 'Test reward handling.');
  write('JOURNAL.md', 'Reward handling verified.');
  write('reward.cjs', 'observe reward');
  const base = {
    outcome: 'Verify rewards',
    requirement: 'Only accept matching rewards',
    acceptance: 'An offline fixture observes the reward. Record the test in JOURNAL.md.',
    dependsOn: [],
    state: 'todo',
    proof: [],
  };
  const s = start(goal, null, null, cwd);
  Object.assign(s, {
    originalGoal: goal,
    priorGoalNotes: ['Start a script now'],
    goalAmendments: [live],
    goalVersion: 1,
    goal:
      'Original request: ' +
      goal +
      '\nEarlier operator context: Start a script now\nOperator amendments: ' +
      live,
  });
  const f = (s.workflow = {
    stage: 'execute',
    route: 'specified',
    active: null,
    sources: sourcesFor(goal, cwd),
    tasks: [
      {
        ...base,
        id: 'T9',
        state: 'blocked',
        operatorRevision: 1,
        outcome: live,
        acceptance: 'Check inventory and start the worker',
        blocker: 'Needs live inventory.',
      },
      { ...base, id: 'T1' },
      { ...base, id: 'T2' },
      { ...base, id: 'T3', dependsOn: ['T1'] },
      { ...base, id: 'T4', dependsOn: ['T2'] },
    ],
  });
  for (const x of f.sources) x.version = version(x.key, cwd);
  const run = receipt(
    'bash',
    { content: [{ type: 'text', text: 'Verified reward handling' }] },
    { command: 'node reward.cjs' },
    cwd,
    { files: ['JOURNAL.md', 'SPEC.md'].map((p) => localPath(p, cwd)) },
  );
  const read = receipt(
    'read',
    { content: [{ type: 'text', text: 'Reward handling verified.' }] },
    { path: 'JOURNAL.md' },
    cwd,
  );
  return { cwd, write, s, f, run, read };
}
function paused(t) {
  const x = fixture(t),
    { s, f, run, read } = x;
  const log = [];
  for (const id of ['T1', 'T3']) {
    const v = f.tasks.find((v) => v.id === id);
    const proof = (
      id === 'T1' ? [run, read] : [{ ...run, versions: { 'reward.cjs': run.versions['reward.cjs'] } }]
    ).map((r) => proofOf(r, 'Reward tested', id));
    Object.assign(v, {
      previous: { proof, summary: 'Passed ' + id },
      revision: 1,
      verifiedCriteria: [{ kind: 'execution', receipts: [run.digest] }],
    });
    log.push({
      kind: 'verified',
      data: {
        task: id,
        proof: proof.map((p) => p.id),
        versions: proof.flatMap((p) => Object.values(p.versions)),
      },
    });
  }
  log.push(
    {
      kind: 'intent',
      data: {
        tool: 'edit',
        task: 'T2',
        id: 'edit',
        target: hash(read.subject),
        preimage: read.versions[read.subject],
      },
    },
    { kind: 'reopened', data: { tasks: ['T1'] } },
    { kind: 'result', data: { id: 'edit', result: 'returned' } },
  );
  Object.assign(f.tasks[2], {
    state: 'blocked',
    reassessed: true,
    blocker: 'Workflow needs attention: Return the report format shown for the current workflow stage.',
  });
  f.active = 'T1';
  f.tasks[1].state = 'doing';
  Object.assign(s, { phase: 'paused', reason: 'Interrupted by user.', inFlight: true });
  x.write('JOURNAL.md', 'New progress.');
  return { ...x, log };
}

test('a maintained source is still read at audit, but editing it neither replans nor invalidates independent runtime tests', (t) => {
  const { s, f, cwd, write, run, read } = fixture(t);
  selectTask(f);
  finishWorkflow(
    s,
    {
      task: 'T1',
      taskResult: 'verified',
      action: 'Verified rewards',
      checks: [run, read].map((r) => ({
        tool: r.name,
        id: r.digest,
        match: r.body,
        note: 'Observed rewards',
      })),
    },
    [run, read],
    { cwd },
  );
  assert.equal(f.tasks[1].state, 'verified');
  assert.equal(refreshEvidence(s, cwd, localPath('JOURNAL.md', cwd)), false);
  write('JOURNAL.md', 'Changed');
  assert.equal(refreshSources(s, cwd), false);
  assert.equal(refreshEvidence(s, cwd), false);
  assert.ok(f.tasks[1].proof.find((p) => p.path === read.subject).citation);
  assert.ok(f.sources.some((x) => x.ref === 'JOURNAL.md'));
  write('SPEC.md', 'Revised requirements.');
  assert.ok(refreshSources(s, cwd));
  assert.equal(f.stage, 'intake');
});

test('an already-bound 2.0.1 milestone is reclassified before its first tracker change', (t) => {
  const { s, f, cwd, run, read, write } = fixture(t);
  Object.assign(f.tasks[1], {
    state: 'verified',
    proof: [proofOf(run, 'Measured reward', 'T1'), proofOf(read, 'Recorded', 'T1')],
    verifiedCriteria: [{ kind: 'execution', receipts: [run.digest] }],
  });
  write('JOURNAL.md', 'New notes');
  assert.equal(refreshEvidence(s, cwd), false);
  assert.equal(f.tasks[1].state, 'verified');
  assert.ok(f.tasks[1].proof[1].citation);
  write('reward.cjs', 'changed');
  assert.ok(refreshEvidence(s, cwd));
});

test('normative or explicitly supplied briefs remain pinned even if the user also asks to maintain them', (t) => {
  for (const explicit of [true, false]) {
    const { s, f, cwd, write } = fixture(t);
    if (!explicit) s.goal = s.originalGoal = 'Follow JOURNAL.md. ' + goal;
    f.sources = sourcesFor(s.goal, cwd, explicit ? ['JOURNAL.md'] : []);
    for (const x of f.sources) x.version = version(x.key, cwd);
    write('JOURNAL.md', 'changed');
    assert.ok(refreshSources(s, cwd));
  }
});

test('resume repairs a proven journal-only cascade and selects the deferred root, not its unrelated live peer', (t) => {
  const { s, f, cwd, log } = paused(t);
  const r = continueRun(s, '', cwd, log);
  selectTask(r.workflow);
  assert.equal(r.workflow.active, 'T2');
  assert.deepEqual(
    r.workflow.tasks.map((t) => t.state),
    ['blocked', 'verified', 'doing', 'verified', 'todo'],
  );
  assert.ok(r.workflow.tasks[1].proof.some((p) => p.citation));
  assert.equal(f.tasks[1].state, 'doing');
  assert.equal(s.phase, 'paused');
  assert.equal(r.events.filter((e) => e.kind === 'verified').length, 0);
});

test('a manual regression, changed input, ambiguous operation or incomplete ledger never restores credit', (t) => {
  for (const change of [
    'manual',
    'prior-reopen',
    'input',
    'history',
    'intent',
    'proof',
    'revision',
    'pending',
    'explicit',
  ]) {
    const { s, f, cwd, log, write } = paused(t);
    if (change === 'manual') log.push({ kind: 'board', data: {} });
    if (change === 'prior-reopen') log.splice(2, 0, { kind: 'reopened', data: { tasks: ['T1'] } });
    if (change === 'input') write('reward.cjs', 'Changed runtime');
    if (change === 'history') log.splice(0, 1);
    if (change === 'intent') log[2].data.target = hash('SPEC.md');
    if (change === 'proof') f.tasks[1].previous.proof[0].id = 'other';
    if (change === 'revision') s.goalVersion++;
    if (change === 'pending') s.pendingEffects = { opaque: true, paths: [] };
    if (change === 'explicit') f.tasks[1].inputs = ['JOURNAL.md'];
    const r = continueRun(s, '', cwd, log);
    assert.ok(!r.workflow.tasks.some((t) => t.state === 'verified'), change);
  }
});

test('the offline request excludes historical takeover, other operator objectives and their tool advice, but not restrictions or new steering', (t) => {
  const { s, f, cwd } = fixture(t);
  f.active = 'T2';
  f.tasks[2].state = 'doing';
  s.quarantine = { journal: { operations: [] } };
  const original = JSON.stringify(s),
    prompt = iterationPrompt(s, { seen: [] }, cwd);
  assert.match(prompt, /OFFLINE TASK/);
  assert.match(prompt, /Never publish/);
  assert.match(prompt, /Do not deploy/);
  assert.doesNotMatch(prompt, /start a script now|live worker|check inventory|api\("namespace"\)/i);
  const tag = `[pi-loop ${s.id} ${s.i}]`,
    msgs = [
      { role: 'user', content: `[pi-loop ${s.id} 1]` },
      { role: 'user', content: 'Fix inventory before I continue.' },
      { role: 'assistant', content: 'inventory report' },
      { role: 'user', content: prompt },
      { role: 'user', content: 'New steering' },
    ];
  assert.deepEqual(projectLoopContext(msgs, s, tag).messages, msgs.slice(3));
  assert.equal(JSON.stringify(s), original);
  f.stage = 'audit';
  assert.match(flowPrompt(s, '', cwd), /Start the live worker/);
});

test('offline task boundary applies before execution, including to annotated observations; ordinary live tasks retain their authority', (t) => {
  const { s, f, cwd } = fixture(t);
  f.active = 'T2';
  f.tasks[2].state = 'doing';
  const name = 'mcp__remote__read_inventory';
  const gate = (toolName, input) =>
    policy(
      s,
      { toolName, input },
      { cwd },
      { pages: new Map(), localPages: new Map(), missing: new Set(), seen: [] },
      [{ name, annotations: { readOnlyHint: true } }],
    );
  for (const [tool, input] of [
    [name, {}],
    ['codemode', { code: `return await tools.${name}({})` }],
    ['codemode', { code: 'return await api("mcp__remote")' }],
    ['bash', { command: 'curl https://example.org' }],
    ['tool_search', { query: 'live worker' }],
  ])
    assert.match(gate(tool, input).reason, /offline/i);
  for (const [tool, input] of [
    ['read', { path: 'reward.cjs' }],
    ['bash', { command: 'node reward.cjs' }],
    ['edit', { path: 'reward.cjs', edits: [] }],
  ])
    assert.ok(!gate(tool, input).reason);
  f.active = 'T9';
  f.tasks[0].state = 'doing';
  assert.ok(!gate(name, {}).reason);
});

test('literal multi-tool API lookup and isolated test lists are recognized without admitting arbitrary calls or options', () => {
  const lookup = (code) => codeObservation({ toolName: 'codemode', input: { code } });
  assert.ok(lookup('return await api("status", "inventory", "logs")')?.discovery);
  assert.ok(!lookup('return await api("status", tools.start({}))'));
  assert.ok(
    searchOnly(
      "rg -n 'reward|status' JOURNAL.md | cut -c1-180 | head -25; wc -l docs/log.md; ls tests/*trip*",
    ),
  );
  assert.ok(!searchOnly('rg -n reward JOURNAL.md | cut -c1-180 > out.md'));
  const cmd = 'node --test tests/one.test.cjs tests/two.test.cjs';
  assert.deepEqual(invocation(cmd)?.runs, ['tests/one.test.cjs', 'tests/two.test.cjs']);
  for (const suffix of [' --watch', ' ../other.js', ' && node other.js'])
    assert.equal(invocation(cmd + suffix), null);
});

test('settling a failed isolated test followed by a successful identical recheck does not waste a recovery iteration', () => {
  const make = (command, result) => ({
    tool: 'bash',
    iteration: 1,
    isolated: true,
    result,
    ...operationGuard({ toolName: 'bash', input: { command } }),
  });
  for (const variant of ['same', 'different', 'pending', 'unconfined']) {
    const a = make('node tests/a.cjs', 'error'),
      b = make(variant === 'different' ? 'node tests/b.cjs' : 'node tests/a.cjs', 'returned');
    if (variant === 'pending') a.result = 'pending';
    if (variant === 'unconfined') a.isolated = false;
    const s = {
      i: 1,
      pendingEffects: {
        opaque: true,
        operations: [a, b],
        paths: ['test.cjs'],
        files: [{ path: 'test.cjs', result: 'returned' }],
      },
    };
    settleOperations(s);
    if (variant === 'same') {
      assert.equal(s.pendingEffects, null);
      assert.ok(s.events.some((e) => e.kind === 'isolated-recheck'));
    } else assert.ok(s.pendingEffects?.opaque, variant);
  }
});
