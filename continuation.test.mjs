import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { start, hash, receipt, proofOf } from './core.mjs';
import { continueRun } from './commands.mjs';
import { criteriaFor, verifyTask, verifyAudit, refreshEvidence, current } from './evidence.mjs';
import { finishWorkflow, flowPrompt, sourcesFor, validateTasks } from './workflow.mjs';
import { policy } from './policy.mjs';
import { operationGuard, settleOperations } from './recovery.mjs';
import { handoffReceipts, retained } from './supervisor.mjs';
import { localPath, invocation } from './execution.mjs';
import { browserCall } from './local-checks.mjs';

const baseline = {
  id: 'T1',
  dependsOn: [],
  outcome: 'Re-verified offline baseline for the current index.html',
  requirement: 'Deterministic sim tests, purchase/reward/pause/speed/handoff/boss suites',
  acceptance:
    '`node tests/sim.test.mjs` prints ALL PASS (report exact count), and the bot suite output shows ≥2 wins with kills/leaks/spent/earned numbers recorded verbatim for the browser read-back comparison',
};
const ui = {
  id: 'T2',
  dependsOn: ['T1'],
  outcome: 'Offline browser verification of the final HTML',
  requirement: 'Open the actual file and play in a real browser',
  acceptance:
    'Fresh CDP session: zero console messages from load through a complete 4× Auto run to the victory modal. Compare to the baseline.',
};
function fixture(
  t,
  tasks = [baseline, ui],
  goal = 'Verify offline play in the browser. Do not change files outside this workspace.',
) {
  const cwd = fs.mkdtempSync(path.join(tmpdir(), 'loop-continuation-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, 'tests'));
  const write = (p, body) => fs.writeFileSync(path.join(cwd, p), body);
  write('index.html', '<title>test</title>');
  write('tests/sim.test.mjs', 'test suite');
  write('tests/another.mjs', 'another suite');
  write('STATUS.md', 'Trip at bank: one deposit, returned to camp.\nOther unrelated work.\n');
  const s = start(goal, null, null, cwd),
    f = (s.workflow = {
      stage: 'execute',
      active: tasks[0].id,
      route: 'specified',
      sources: sourcesFor(goal, cwd),
      tasks: validateTasks(tasks),
    });
  const task = f.tasks[0];
  task.state = 'doing';
  const result = (tool, args, text, meta) =>
    receipt(tool, { content: [{ type: 'text', text }] }, args, cwd, meta);
  const run = (file = 'tests/sim.test.mjs', args = '') =>
    result('bash', { command: 'node ' + file + args }, 'PASS trip at bank, returned to camp. ALL PASS 160.', {
      files: ['index.html', localPath('STATUS.md', cwd)],
    });
  const read = (file, args = {}, body = fs.readFileSync(path.join(cwd, file), 'utf8')) =>
    result('read', { path: file, ...args }, body);
  const verify = (...hits) => verifyTask(s, task, hits, hits, cwd);
  const finish = (...hits) =>
    finishWorkflow(
      s,
      {
        task: task.id,
        taskResult: 'verified',
        action: 'Trip at bank verified',
        checks: hits.map((r) => ({ tool: r.name, id: r.digest, match: r.body, note: 'observed' })),
      },
      hits,
      { cwd },
    );
  return { s, f, task, cwd, read, run, write, verify, finish };
}

test('simulation outputs for later browser comparison require the named execution, not a browser or a log', (t) => {
  const { s, task, cwd, run, read, verify, finish, f } = fixture(t);
  assert.deepEqual(criteriaFor(s, task, cwd), [{ kind: 'run', path: 'tests/sim.test.mjs' }]);
  assert.throws(() => verify(read('tests/sim.test.mjs')), /run tests\/sim/);
  assert.throws(() => verify(run('tests/another.mjs')), /run tests\/sim/);
  const testRun = run();
  finish(testRun);
  assert.equal(task.state, 'verified', s.next);
  assert.deepEqual(task.verifiedCriteria[0].receipts, [testRun.digest]);
  assert.deepEqual(
    criteriaFor(s, f.tasks[1], cwd).map((x) => x.kind),
    ['browser', 'console'],
  );
  assert.throws(() => verifyTask(s, f.tasks[1], [testRun], [testRun], cwd), /browser/);
  assert.throws(
    () => verifyTask(s, f.tasks[1], [{ kind: 'browser', page: 1, body: 'ready' }], [], cwd),
    /interaction/,
  );
  assert.throws(
    () => verifyTask(s, f.tasks[1], [{ kind: 'browser', page: 1, interacted: true, body: 'ready' }], [], cwd),
    /console/,
  );
});

test('comparison language never suppresses an actual browser obligation, typed criterion or single-task goal', (t) => {
  const { s, task, cwd, f } = fixture(t);
  for (const change of [
    { outcome: 'Browser verification' },
    { acceptance: baseline.acceptance + '. Then compare in Chrome.' },
    { acceptance: 'Run the browser comparison and save results.' },
    { criteria: [{ kind: 'browser' }] },
  ])
    assert.ok(criteriaFor(s, { ...task, ...change }, cwd).some((c) => c.kind === 'browser'));
  f.tasks = [task];
  assert.ok(criteriaFor(s, task, cwd).some((c) => c.kind === 'browser'));
  for (const acceptance of [
    'Read notes about `node tests/sim.test.mjs`.',
    'Do not run node tests/sim.test.mjs.',
    'If available, run node tests/sim.test.mjs.',
  ])
    assert.ok(!criteriaFor(s, { ...task, acceptance }, cwd).some((c) => c.kind === 'run'));
});

test('a same-session UI interaction needs console evidence from that journey, not zero errors on a different or filtered view', (t) => {
  const { s, task, cwd, verify } = fixture(t);
  Object.assign(task, {
    outcome: 'Verify human controls',
    requirement: 'Keep the current seed',
    acceptance: 'In the same file:// session: a build via keyboard and pointer. Zero console messages.',
  });
  assert.deepEqual(
    criteriaFor(s, task, cwd).map((c) => c.kind),
    ['browser', 'console'],
  );
  const discover = (offline) =>
    policy(
      s,
      { toolName: 'tool_search', input: { query: 'Chrome browser' } },
      { cwd },
      { offline, localPages: new Map(), pages: new Map(), seen: [], missing: new Set() },
      [],
    );
  assert.ok(discover(task).discovery);
  assert.equal(discover(baseline).detour, 'offline');
  const state = {
    kind: 'browser',
    page: 2,
    interacted: true,
    body: 'Tower built.',
    session: 'fresh',
    modes: ['keyboard', 'pointer'],
  };
  const idle = { ...state, page: 3, interacted: false };
  const log = { kind: 'console', page: 2, body: 'No console messages found.', session: 'fresh' };
  for (const modes of [undefined, ['keyboard'], ['pointer']])
    assert.throws(() => verify({ ...state, modes }, log), /keyboard and pointer/);
  assert.throws(() => verify(state, { ...log, session: 'other' }), /console/);
  assert.doesNotThrow(() => verify(state, log));
  for (const change of [
    { page: 3 },
    { filtered: true },
    { body: '2 messages, 0 errors' },
    { body: 'msgid=7 [error] Broken function []' },
    { body: 'msgid=7 [log] No console messages found.' },
  ])
    assert.throws(() => verify(state, idle, { ...log, ...change }), /console/);
  assert.throws(() => verify(idle, { ...log, page: 3 }), /interaction/);
  assert.throws(() => verify(state, { ...log, filtered: 'errors' }), /console/);
  task.acceptance = task.acceptance.replace('Zero console messages', 'No console errors');
  assert.doesNotThrow(() => verify(state, { ...log, filtered: 'errors' }));
});

test('old browser-only credit does not stand in for a named execution; stalled resume discards a failed method, not intent', (t) => {
  const { s, cwd, task, read } = fixture(t);
  const next = 'Wait for the obsolete gate to be lifted and navigate the old page.';
  Object.assign(task, { remaining: next, lastFinding: next, detours: 2, investigations: 1 });
  Object.assign(s, {
    i: 66,
    phase: 'paused',
    stalls: 4,
    inFlight: false,
    next,
    reason: 'Four attempts without verified progress. ' + next,
    decisions: [{ task: 'T1', iteration: 66, revision: 0, description: next }],
  });
  const resumed = continueRun(s, '', cwd);
  assert.doesNotMatch(flowPrompt(resumed, '', cwd, true), /obsolete gate/);
  assert.equal(resumed.goal, s.goal);
  assert.equal(resumed.workflow.tasks[0].acceptance, baseline.acceptance);
  assert.equal(resumed.workflow.tasks[0].detours, undefined);
  assert.equal(resumed.decisions.length, 1);
  const old = read('index.html');
  Object.assign(task, {
    state: 'verified',
    summary: 'Previously claimed',
    proof: [proofOf(old, 'Old evidence', 'T1')],
    verifiedCriteria: [{ kind: 'browser', receipts: [old.digest] }],
  });
  assert.ok(refreshEvidence(s, cwd));
  assert.equal(task.recheck, true);
  assert.equal(task.previous.proof[0].id, old.digest);
});

test('returned workspace page opens are repeatable through direct and literal transport, not an exemption for other effects', (t) => {
  const { s, cwd } = fixture(t);
  const url = pathToFileURL(path.join(cwd, 'index.html')).href;
  const op = (name, input) => ({ toolName: 'mcp__chrome__' + name, input });
  const wrap = (e) => ({
    toolName: 'codemode',
    input: { code: `return await tools.${e.toolName}(${JSON.stringify(e.input)});` },
  });
  const open = op('new_page', { url }),
    click = op('click', { pageId: 7, uid: '9_1' });
  const held = (e) => ({ tool: e.toolName, result: 'returned', ...operationGuard(e, cwd) });
  const olderOpen = held(open);
  const operations = [
    olderOpen,
    held(wrap(open)),
    held(click),
    held({ toolName: 'codemode', input: { code: 'unrelated()' } }),
  ];
  s.quarantine = { journal: { operations } };
  const before = JSON.stringify(s.quarantine),
    pages = new Map();
  const gate = (e) =>
    policy(s, e, { cwd }, { localPages: pages, pages: new Map(), seen: [], missing: new Set() }, []);
  for (const event of [open, wrap(open)]) assert.ok(!gate(event).reason, gate(event).reason);
  assert.equal(JSON.stringify(s.quarantine), before);
  for (const event of [
    click,
    wrap(click),
    op('new_page', { url: 'https://example.org' }),
    op('navigate_page', { url, pageId: 7 }),
    op('evaluate_script', { pageId: 7, function: '()=>1' }),
    op('new_page', { url, initScript: 'run()' }),
  ])
    assert.ok(gate(event).reason);
  pages.set(8, url);
  const fresh = op('click', { pageId: 8, uid: '10_2' });
  assert.ok(!gate(fresh).reason);
  assert.ok(!gate(wrap(fresh)).reason);
  operations.push(held(fresh));
  assert.ok(gate(fresh).reason);
  assert.ok(gate(wrap(fresh)).reason);
  olderOpen.result = 'pending';
  assert.ok(gate(open).reason);
  assert.ok(gate(wrap(open)).reason);
  olderOpen.result = 'returned';
  s.doNotReplay = [olderOpen.fingerprint];
  assert.ok(gate(open).reason);
  assert.ok(gate(wrap(open)).reason);
});

test('single-call browser transport accepts identifier keys but never a computed value, spread or sibling', () => {
  const call = (expr) =>
    browserCall({
      toolName: 'codemode',
      input: { code: 'return await tools.mcp__chrome__new_page(' + expr + ');' },
    });
  assert.equal(call('{ url: "file:///game.html",timeout:2000 }').args.timeout, 2000);
  for (const p of [
    '{url: location.href}',
    '{url:`file:///game.html`}',
    '{...settings}',
    '{url: "ok"}); outside({a:1}',
    '{url:"ok", initScript: run()}',
  ])
    assert.equal(call(p), null, p);
});

test('bounded discovery includes ordinary sorted listings, file filters and checksum probes, not arbitrary flags or output', () => {
  const recognized = (command) => operationGuard({ toolName: 'bash', input: { command } }).inspection;
  for (const cmd of [
    'ls -S .cache | head -15',
    "rg --files --hidden -g '*data*.js' -g '*common_functions*.js' -g '*runner*.js' -g '*frog-bank*'",
    "sha256sum .cache/operator-v18327.js .cache/old_common_functions.js; find . -name 'data.js'",
  ])
    assert.ok(recognized(cmd), cmd);
  for (const cmd of [
    'sha256sum --check payload',
    'sha256sum one > other',
    'sha256sum',
    'rg --files --pre script',
    'ls -S x; node change.js',
    'find . -exec test',
    'rg -g file | sh',
  ])
    assert.ok(!recognized(cmd), cmd);
});

test('bounded discovery errors settle independently, but interrupted, unclassified or failed effects survive', () => {
  const op = (cmd, result) => ({
    id: hash(cmd).slice(0, 16),
    iteration: 613,
    tool: 'bash',
    result,
    ...operationGuard({ toolName: 'bash', input: { command: cmd } }),
  });
  const failed = op('ls .cache/*data* .cache/*common*', 'error'),
    passed = { ...op('node tests/route.cjs', 'returned'), isolated: true };
  for (const bad of [
    null,
    op('node change.cjs', 'error'),
    op('ls .cache/*data*', 'pending'),
    op('ls a; rm a', 'error'),
    { ...failed, inspection: undefined },
    { ...failed, iteration: 612 },
  ]) {
    const s = {
      i: 613,
      pendingEffects: { paths: [], opaque: true, operations: [failed, passed, ...(bad ? [bad] : [])] },
    };
    settleOperations(s);
    assert.equal(!!s.pendingEffects, !!bad);
    if (!bad) assert.ok(s.events.some((x) => x.kind === 'inspection-error'));
  }
  for (const other of [{ lostUncertain: true }, { paths: ['a'], files: [{ path: 'a', result: 'error' }] }]) {
    const s = { i: 613, pendingEffects: { paths: [], opaque: true, operations: [failed, passed], ...other } };
    settleOperations(s);
    assert.ok(s.pendingEffects);
  }
});

const trip = {
  id: 'T13',
  dependsOn: [],
  outcome: 'Return to camp after a reload',
  requirement: 'Avoid duplicate deposits',
  acceptance:
    'Run the unmodified player offline with mocked APIs. One bank deposit and return to camp. Update STATUS.md and the operator guide.',
};
const maintained = 'Test trips. Keep STATUS.md current. Do not deploy.';
test('an execution plus a relevant maintained-tracker passage survives unrelated edits; audit still checks that passage and runtime', (t) => {
  const { s, cwd, task, run, read, write, verify, finish, f } = fixture(t, [trip], maintained);
  const r = run(),
    passage = read('STATUS.md', { offset: 1, limit: 1 }, 'Trip at bank: one deposit, returned to camp.'),
    other = read('STATUS.md', { offset: 2, limit: 1 }, 'Other unrelated work.');
  assert.throws(() => verify(r));
  assert.throws(() => verify(passage));
  assert.throws(() => verify(r, other));
  finish(r, passage);
  assert.equal(task.state, 'verified', s.next);
  assert.ok(task.proof.find((p) => p.id === passage.digest).citation);
  assert.equal(f.stage, 'audit');
  write('STATUS.md', 'New work only.');
  assert.equal(refreshEvidence(s, cwd), false);
  const audit = [read('tests/sim.test.mjs'), read('STATUS.md')];
  assert.throws(() => verifyAudit(s, audit, audit, cwd, [{}, { note: 'T13', match: 'New work only.' }]));
  write('STATUS.md', 'One bank deposit; returned to camp.\nMore work.');
  audit[1] = read('STATUS.md');
  verifyAudit(s, audit, audit, cwd, [{}, { note: 'T13', match: 'One bank deposit; returned to camp.' }]);
  write('index.html', 'changed runtime');
  assert.ok(refreshEvidence(s, cwd));
});

test('the audit requests exact missing source ranges, then accepts the complete document and tested input', (t) => {
  const { s, cwd, run, read, finish, f } = fixture(t, [trip], maintained);
  const line = 'Trip at bank: one deposit, returned to camp.';
  finish(run(), read('STATUS.md', { offset: 1, limit: 1 }, line));
  assert.equal(f.stage, 'audit');
  const source = (offset, body) => ({
    ...read('STATUS.md', { offset, limit: 1 }, body),
    sourceKey: f.sources[0].key,
  });
  const script = read('tests/sim.test.mjs');
  const report = {
    state: 'done',
    action: 'Audited the tested input and the record',
    checks: [{ id: script.digest, tool: 'read', match: 'test suite', note: 'Audited the script' }],
  };
  // Even a matching line appended after the requested range cannot count.
  const first = source(1, line + '\nOther unrelated work.');
  finishWorkflow(s, report, [first, script], { cwd });
  assert.match(s.next, /offset=2 limit=1/);
  assert.equal(s.phase, 'active');
  finishWorkflow(s, report, [first, source(2, 'Other unrelated work.'), script], { cwd });
  assert.equal(s.phase, 'complete', s.next);
});

test('explicit deliverables, direct arguments, runtime inputs and normative documents stay strict', (t) => {
  const { s, cwd, task, run, read, write, verify, finish, f } = fixture(t, [trip], maintained);
  const passage = read('STATUS.md', { offset: 1, limit: 1 }, 'Trip at bank: one deposit, returned to camp.');
  for (const change of [
    { inputs: ['STATUS.md'] },
    { criteria: [{ kind: 'file', path: 'STATUS.md' }] },
    { outcome: 'Update STATUS.md' },
    { acceptance: trip.acceptance + ' STATUS.md must contain "Ready".' },
  ]) {
    assert.throws(
      () => verifyTask(s, { ...task, ...change }, [run(), passage], [run(), passage], cwd),
      /complete current|Required text/,
    );
  }
  f.sources[0].explicit = true;
  assert.throws(() => verify(run(), passage), /complete current/);
  delete f.sources[0].explicit;
  assert.throws(() => verify(run('tests/sim.test.mjs', ' STATUS.md'), passage), /complete current/);
  finish(run('tests/sim.test.mjs', ' STATUS.md'), read('STATUS.md'));
  assert.equal(task.state, 'verified', s.next);
  write('STATUS.md', 'newer');
  assert.ok(refreshEvidence(s, cwd));
});

test('full-document correction identifies exact missing offsets and does not accept wrong lines or stale ranges', (t) => {
  const { read, verify, write } = fixture(
    t,
    [{ ...trip, acceptance: 'Read the deliverable.', outcome: 'Update STATUS.md' }],
    'Update STATUS.md',
  );
  const lines = ['a line', 'two words', 'three words', 'four words', 'last line'];
  write('STATUS.md', lines.join('\n') + '\n');
  const head = read(
    'STATUS.md',
    { offset: 1, limit: 2 },
    lines.slice(0, 2).join('\n') + '\n\n[3 more lines]',
  );
  const end = read('STATUS.md', { offset: 5, limit: 1 }, lines[4]);
  const gap = read('STATUS.md', { offset: 3, limit: 2 }, lines.slice(2, 4).join('\n'));
  assert.throws(() => verify(head, end), /offset[=: ]+3.*limit[=: ]+2/);
  assert.throws(() => verify(head, end, { ...gap, body: 'unrelated' }));
  verify(head, gap, end);
  write('STATUS.md', lines.join('\n') + '!');
  assert.throws(() => verify(head, gap, end));
});

test('mixed glob and explicit suite members retain real script bindings, not ambient tracker dependencies', (t) => {
  const { s, cwd, task, read, write, finish } = fixture(t, [trip], maintained);
  write('tests/event-a.test.cjs', 'a');
  write('tests/event-b.test.cjs', 'b');
  const command = 'node --test tests/event-*.test.cjs tests/another.mjs';
  const check = invocation(command, cwd);
  assert.ok(check?.fixture);
  assert.deepEqual(check.runs, ['tests/event-a.test.cjs', 'tests/event-b.test.cjs', 'tests/another.mjs']);
  for (const bad of [
    ' tests/missing-*.test.cjs',
    ' tests/event-a.test.cjs',
    ' ../outside.js',
    ' --watch',
    '; echo ok',
  ])
    assert.equal(invocation(command + bad, cwd), null);
  const r = receipt(
    'bash',
    { content: [{ type: 'text', text: 'PASS bank deposit and safe return to camp' }] },
    { command },
    cwd,
    { files: [localPath('STATUS.md', cwd)] },
  );
  finish(r, read('STATUS.md'));
  assert.equal(task.state, 'verified', s.next);
  write('STATUS.md', 'New update');
  assert.equal(refreshEvidence(s, cwd), false);
  const execution = task.proof.find((p) => p.kind === 'execution');
  assert.ok(current(execution, cwd));
  write('tests/event-c.test.cjs', 'c');
  assert.ok(!current(execution, cwd));
  assert.ok(refreshEvidence(s, cwd));
});

test('only a confirmed, current isolated script measurement can accompany normal same-task continuity', (t) => {
  const { s, task, run, cwd, write } = fixture(t);
  task.remaining = 'Inspect the output';
  const shell = run(),
    isolated = { ...run(), isolated: true };
  const carry = (r) =>
    retained(s, handoffReceipts(s, { task: 'T1', native: true, version: 0, seen: [r] }), cwd);
  assert.equal(carry(shell).length, 0);
  assert.equal(carry(isolated).length, 1);
  s.needsInspection = true;
  assert.equal(carry(isolated).length, 0);
  s.needsInspection = false;
  write('index.html', 'new version');
  assert.equal(carry(isolated).length, 0);
});
