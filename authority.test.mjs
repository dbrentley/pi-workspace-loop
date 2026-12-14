// A status response is not proof of an operator-requested change. These are
// disposable snapshots and synthetic observations; no services are contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { start, receipt, proofOf, pauseNotice } from './core.mjs';
import { checkpointTool } from './checkpoint.mjs';
import * as workloads from './workload.mjs';
import { continueRun, revise } from './commands.mjs';
import { criteriaFor, verifyTask, verifyAudit } from './evidence.mjs';
import { flowPrompt, finishWorkflow, scheduleTask, selectTask, sourcesFor } from './workflow.mjs';
import { retryRoot } from './scheduling.mjs';
import { taskGoal } from './scope.mjs';
import { policy } from './policy.mjs';
import { blocker } from './verification.mjs';
import { resultsText } from './results.mjs';
import { profileReading, workload } from './workload.mjs';

const original = 'Follow SPEC.md. Keep COVERAGE.md current. Do not start live gameplay during development.';
const earlier = 'Use both cached inputs for the offline check; do not start live gameplay.';
const live =
  'Start the basic leveling script for my character while continuing development. First check whether it is already running so there is no duplicate. This changes the earlier offline-only instruction only for basic leveling; keep development tests offline. Do not deploy or expand permissions.';
const question = 'Are you going to start a script or is my character going to sit idle?';
const wrong =
  'The final instruction not to start live gameplay supersedes the earlier leveling-start exception.';
const stale =
  'Complete the requested post-execution review of COVERAGE.md lines 121–351 and 358–441 in bounded reads.';
const observer = 'mcp__workspace__get_worker';
const query = { character: 'Aria' };
const running = { character: 'Aria', script: 'basic-leveling.js', running: true };
const status = { character: 'Aria', online: true, codeRunning: true };
const observation = (body, args = query, name = observer) =>
  receipt(
    name,
    {
      content: [{ type: 'text', text: typeof body === 'string' ? body : JSON.stringify(body) }],
    },
    args,
    process.cwd(),
    { observed: true },
  );
function board(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'authority-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(path.join(cwd, 'SPEC.md'), 'Run a test.');
  writeFileSync(path.join(cwd, 'COVERAGE.md'), 'Bank test, one deposit.\nOther work.');
  const old = observation(status);
  const prior = (id, operatorRevision, outcome) => ({
    id,
    operatorRevision,
    outcome,
    state: 'verified',
    dependsOn: [],
    requirement:
      'Apply the effective goal, giving operator amendments precedence over older conflicting task wording.',
    acceptance:
      'Verify the requested change with actual evidence; a promise or acknowledgment is not completion. If this is a constraint on ongoing work, show how the actual work meets it.',
    summary: 'CODE running. Script identity and XP gain unknown.',
    proof: [proofOf(old, 'CODE active', id)],
    verifiedCriteria: [{ kind: 'outcome', receipts: [old.digest] }],
  });
  const blocker =
    'Controller stopped repeated unchanged reads without progress on T13. No new authorization requested.';
  const trip = {
    id: 'T13',
    state: 'blocked',
    dependsOn: [],
    proof: [],
    outcome: 'Bank recovery',
    requirement: 'One deposit',
    acceptance:
      'Run the shipped player offline with mocked APIs. Verify the deposit. Update COVERAGE.md and the operator guide; do not start live gameplay.',
    remaining: stale,
    lastFinding: 'Deposit checked.',
    blocker,
    reassessed: true,
    investigations: 3,
  };
  const s = Object.assign(start(original, null, null, cwd), {
    phase: 'paused',
    i: 657,
    inFlight: false,
    reason: 'No runnable tasks: T13 (0 downstream tasks waiting): ' + blocker,
    next: stale,
    originalGoal: original,
    priorGoalNotes: [earlier, 'Start a script now'],
    goalAmendments: [live, question],
    goalVersion: 2,
    clarifications: [earlier, 'Start a script now', live, question],
    goal: [original, earlier, live, question].join('\n'),
    decisions: [{ iteration: 657, revision: 2, task: 'T24', kind: 'inference', description: wrong }],
    workflow: {
      stage: 'execute',
      route: 'specified',
      active: null,
      sources: sourcesFor(original, cwd),
      tasks: [prior('T27', 2, question), prior('T24', 1, live), trip],
    },
  });
  const current = s.workflow.tasks[1];
  const verify = (...hits) => verifyTask(s, current, hits, hits, cwd);
  return { s, cwd, current, trip, verify };
}

test('resume on an exhausted root drops model tactics, rechecks unsupported credit and archives a legacy status question', (t) => {
  const { s, cwd } = board(t),
    source = structuredClone(s);
  const after = continueRun(s, '', cwd);
  scheduleTask(after);
  assert.deepEqual(s, source);
  assert.doesNotMatch(
    resultsText(s, cwd),
    /^Verified T2[47]/m,
    'status-only credit is historical even before resume',
  );
  assert.equal(after.workflow.active, 'T13');
  const prompt = flowPrompt(after, '', cwd, true);
  assert.doesNotMatch(prompt, /121–351|358–441|leveling script|sit idle|supersedes/);
  assert.match(prompt, /"passage":true/);
  assert.match(prompt, /Do not deploy/);
  const check = after.workflow.tasks.find((x) => x.id === 'T24');
  assert.equal(check.state, 'recheck');
  assert.equal(check.previous.proof[0].id, s.workflow.tasks[1].proof[0].id);
  assert.ok(!after.workflow.tasks.some((x) => x.id === 'T27'));
  assert.ok(after.workflow.history.some((h) => h.tasks.some((x) => x.id === 'T27')));
  assert.deepEqual(after.goalAmendments, [live, question]);
  assert.doesNotMatch(resultsText(after, cwd), /^Verified T2[47]/m);
  after.workflow.tasks.find((x) => x.id === 'T13').state = 'verified';
  selectTask(after.workflow);
  assert.equal(after.workflow.active, 'T24');
  assert.doesNotMatch(flowPrompt(after, '', cwd, true), /supersedes|121–351|sit idle/);
  assert.ok(!after.events.some((e) => e.kind === 'verified'));
  after.workflow.stage = 'audit';
  assert.doesNotMatch(flowPrompt(after, '', cwd, true), /supersedes the earlier leveling/);
});

test('ordinary pause and real missing-input blockers retain their own useful handoff; automatic exhaustion does not', (t) => {
  const { s, trip, cwd } = board(t);
  trip.state = 'doing';
  s.workflow.active = trip.id;
  s.reason = 'Paused by user.';
  assert.equal(continueRun(s, '', cwd).workflow.tasks.find((x) => x.id === 'T13').remaining, stale);
  trip.state = 'blocked';
  s.workflow.active = null;
  trip.blocker = 'Permission/input needed: secret unavailable.';
  assert.ok(retryRoot(s, true));
  assert.equal(trip.remaining, stale);
  trip.state = 'blocked';
  trip.reassessed = false;
  trip.blocker = 'Four attempts without verified progress. Old implementation idea.';
  assert.ok(retryRoot(s));
  assert.ok(!trip.remaining);
  assert.ok(!s.next.includes('121–351'));
});

test('explicit resume restores an exhausted sibling without taking over pending work or a genuine input hold', (t) => {
  const { s, trip, cwd, current } = board(t);
  s.workflow.tasks = [
    trip,
    { ...trip, id: 'T14', blocker: 'Permission/input needed: private source' },
    {
      ...current,
      state: 'doing',
      id: 'T4',
      proof: [],
      operatorRevision: undefined,
      outcome: 'Take screenshots',
    },
  ];
  s.workflow.active = 'T4';
  s.phase = 'paused';
  s.reason = 'Controller could not close the tool batch. No new authority is needed.';
  s.i = 101;
  s.inFlight = true;
  s.pendingEffects = {
    opaque: true,
    paths: ['a.cjs', 'b.cjs'],
    operations: [{ tool: 'codemode', result: 'returned', id: 'op' }],
  };
  const after = continueRun(s, '', cwd);
  assert.ok(after.needsInspection);
  assert.deepEqual(after.pendingEffects, s.pendingEffects);
  assert.equal(after.workflow.active, 'T4');
  const [sibling, manual] = after.workflow.tasks;
  assert.equal(sibling.state, 'todo');
  assert.equal(sibling.remaining, undefined);
  assert.equal(sibling.previousAttempt.remaining, stale);
  assert.equal(manual.state, 'blocked');
  assert.equal(manual.remaining, stale);
});

test('legacy constraints stay before the relevant amendment, never after it; newest matching instruction wins', (t) => {
  const { s, cwd, current, trip } = board(t);
  const active = taskGoal(s, current);
  assert.ok(active.includes('do not start live gameplay'));
  assert.ok(
    active.lastIndexOf('do not start live gameplay') < active.indexOf('Start the basic leveling script'),
    active,
  );
  assert.doesNotMatch(active, /sit idle|Start a script now/);
  assert.doesNotMatch(
    taskGoal(s, trip),
    /Start the basic leveling script|sit idle|already running|no duplicate/,
  );
  const amended = revise(s, 'Keep all other work offline.', cwd);
  const next = taskGoal(
    amended,
    amended.workflow.tasks.find((x) => x.id === 'T24'),
  );
  assert.ok(next.includes('Start the basic leveling script'));
  assert.doesNotMatch(next, /sit idle|Start a script now/);
  assert.match(next, /Keep all other work offline/);
  const again = revise(amended, 'Do not start live gameplay during development.', cwd);
  const order = taskGoal(
    again,
    again.workflow.tasks.find((x) => x.id === 'T24'),
  );
  assert.ok(
    order.lastIndexOf('Do not start live gameplay during development.') >
      order.indexOf('Start the basic leveling script'),
  );
  assert.deepEqual(s.goalAmendments, [live, question]);
});

test('the named active workload must be identified as running in the same observation; status, prose, unrelated telemetry and static files cannot pass', (t) => {
  const { s, cwd, current, verify } = board(t);
  assert.ok(criteriaFor(s, current, cwd).some((c) => c.kind === 'running'));
  for (const invalid of [
    status,
    { ...running, running: false },
    { ...running, script: 'other.js' },
    { ...running, script: 'advanced-leveling.js' },
    { ...running, script: 'not-basic-leveling.js' },
    { ...running, online: false },
    { ...running, code_running: false },
    { ...running, character: 'Bob' },
    { ...running, success: false },
    { ...running, instances: 2 },
    { ...running, blocked: true },
    { ...running, stopped: true },
    { script: 'leveling.js', state: 'not running' },
    { script: 'leveling.js', state: 'stopped', running: true },
    { running: true, config: { script: 'leveling.js' } },
    [
      { script: 'leveling.js', running: false },
      { script: 'other.js', running: true },
    ],
    { note: 'leveling.js is running', active: false },
    'XP: 100 XP: 101',
    'not running leveling.js',
  ])
    assert.throws(() => verify(observation(invalid)), /running|active/i, JSON.stringify(invalid));
  assert.throws(() => verify(observation({ script: 'leveling.js' }), observation(status)));
  assert.throws(() => verify({ ...observation(running), observed: false, kind: 'read', name: 'read' }));
  const valid = observation(running);
  const bound = verify(observation(status), valid).criteria.find((c) => c.kind === 'running');
  assert.deepEqual(bound.receipts, [valid.digest]);
  assert.ok(
    !verify(valid).criteria.some((c) => c.kind === 'increase'),
    'starting and proving a gain are different requests',
  );
  assert.doesNotThrow(() => verifyTask(s, current, [valid], [valid, observation(running)], cwd));
  assert.throws(() =>
    verifyTask(s, current, [valid], [valid, observation({ ...running, running: false })], cwd),
  );
  assert.throws(() =>
    verifyTask(s, current, [valid], [valid], cwd, 'Status does not identify the script or confirm XP gain.'),
  );
  assert.throws(() => verifyTask(s, current, [valid], [valid], cwd, 'The runner is unverified.'));
  assert.throws(() => verifyTask(s, current, [valid], [valid], cwd, 'XP is increasing.'), /XP/);
  assert.doesNotThrow(() =>
    verifyTask(
      s,
      current,
      [valid],
      [valid],
      cwd,
      'The identified script is running. XP gain is not verified.',
    ),
  );
  current.outcome += ' Verify that XP is increasing.';
  assert.throws(() => verify(valid), /XP/);
  assert.throws(
    () =>
      verify(observation({ ...running, xp: 30 }), observation({ ...running, xp: 31 }, { character: 'Bob' })),
    /XP/,
  );
  assert.throws(() => verify(observation({ ...running, xp: 30, next: { xp: 31 } })), /XP/);
  assert.doesNotThrow(() => verify(observation({ ...running, xp: 30 }), observation({ ...running, xp: 31 })));
});

test('a live named runtime is alternate evidence, never a bridge, saved slot, ambiguous owner or start clearance', (t) => {
  const { s, current, verify, cwd } = board(t);
  const runtime = { script_name: 'basic-leveling.js', running: true };
  const live = { character: 'Aria', online: true, runtime };
  const good = observation(live, query, 'mcp__workspace__get_runtime');
  assert.throws(() => verify(observation(live, query, 'mcp__workspace__al_bridge_status')), /running/);
  assert.throws(() => verify(observation({ ...live, runtime: { ...runtime, error: 'stale' } })), /running/);
  const binding = verify(good).criteria.find((c) => c.kind === 'running');
  assert.ok(binding.identity);
  for (const bad of [
    { ...live, runtime: null, assignment: runtime },
    { ...live, bridge: runtime, runtime: null },
    { ...live, runtime: { ...runtime, character: 'Bob' } },
    { ...live, code_running: false },
    { ...live, script: 'other' },
    { ...live, runtime: { ...runtime, offline: true } },
    { ...live, runtime: { ...runtime, running: false } },
    { ...live, online: false },
    { ...live, runtime: { ...runtime, instances: 2 } },
    { ...live, runtime: { script_name: runtime.script_name }, code_running: true },
  ])
    assert.throws(() => verify(observation(bad)), /running/);
  const event = {
    toolName: 'mcp__workspace__start_script',
    input: { character: 'Aria', script: 'basic-leveling.js' },
  };
  s.workflow.active = current.id;
  current.state = 'doing';
  assert.match(
    policy(
      s,
      event,
      { cwd },
      {
        seen: [observation({ ...live, runtime: { ...runtime, running: false } })],
        pages: new Map(),
        localPages: new Map(),
      },
      [],
    ).reason,
    /duplicate/,
  );
});

test('Shelly 664: two inconclusive status reports release independent work; no identity, start or credit inferred', (t) => {
  const { s, current, trip, cwd } = board(t);
  s.phase = 'active';
  s.workflow.active = current.id;
  current.state = 'doing';
  current.proof = [];
  delete current.verifiedCriteria;
  trip.state = 'todo';
  for (let i = 1; i <= 2; i++) {
    s.i++;
    const r = observation({ ...status, uptime: i });
    finishWorkflow(
      s,
      {
        task: 'T24',
        taskResult: 'working',
        action: 'Host online, script identity unknown ' + i,
        remaining: 'Obtain script identity from the active runtime ' + i,
        checks: [{ tool: r.name, id: r.digest, note: 'Observed host only' }],
      },
      [r],
      { cwd, native: true },
    );
    if (i === 1) assert.match(flowPrompt(s, '', cwd, true), /get_worker.*different|different.*get_worker/i);
  }
  assert.equal(current.state, 'blocked');
  assert.match(current.blocker, /duplicate/);
  assert.equal(s.phase, 'active');
  assert.ok(!current.verifiedCriteria);
  scheduleTask(s);
  assert.equal(s.workflow.active, 'T13');
});

test('a second authorized runtime query resolves a missing identity, but the audit must see it again', (t) => {
  const { s, current, cwd } = board(t);
  s.workflow.tasks = [current];
  s.workflow.active = current.id;
  s.phase = 'active';
  current.state = 'doing';
  current.proof = [];
  delete current.verifiedCriteria;
  const first = observation(status),
    second = observation({ ...status, runtime: { script: 'basic-leveling.js', state: 'active' } });
  for (const [taskResult, r] of [
    ['working', first],
    ['verified', second],
  ]) {
    finishWorkflow(
      s,
      {
        task: 'T24',
        taskResult,
        action: 'Measured runtime status.',
        remaining: 'Identify the running script.',
        checks: [{ tool: r.name, id: r.digest, note: 'Status' }],
      },
      [r],
      { cwd, native: true },
    );
  }
  assert.equal(current.state, 'verified');
  assert.ok(!current.identityGap);
  assert.throws(() => verifyAudit(s, [first], [first], cwd), /running/);
  assert.doesNotThrow(() => verifyAudit(s, [second], [second], cwd));
});

test('saved level rollover is reported separately; only a current active script identifies the runner', (t) => {
  const { s, current, cwd, verify } = board(t);
  current.state = 'blocked';
  current.proof = [];
  delete current.verifiedCriteria;
  const c = workload(s, current);
  const sample = (level, xp, name = 'Aria') =>
    observation(
      { ...status, profile: { name, level, xp }, runtime: null },
      query,
      'mcp__game__get_character',
    );
  for (const r of [sample(67, 142331107), sample(68, 67452410), sample(69, 0, 'Other')]) {
    profileReading(current, c, r, 2);
    assert.throws(() => verify(r), /running/);
  }
  assert.match(
    resultsText(s, cwd),
    /level 67, 142331107 XP.*→ level 68, 67452410 XP.*Not live XP or runner identity/,
  );
  assert.ok(!JSON.stringify(current.profileReadings).includes('Aria'));
  assert.doesNotThrow(() => verify(observation({ ...status, active_script_name: 'basic-leveling.js' })));
  assert.throws(() => verify(observation({ ...status, active_script_name: 'other.js' })));
  assert.throws(() =>
    verify(observation({ ...status, active_script_name: 'basic-leveling.js', script: 'other' })),
  );
  assert.throws(() =>
    verify(observation({ ...status, profile: { active_script_name: 'basic-leveling.js' } })),
  );
});

test('Ada 141: explicit resume resets both exhausted methods without releasing a real permission hold', (t) => {
  const { s, cwd, trip } = board(t);
  s.i = 141;
  s.workflow.tasks = [
    { ...trip, id: 'T3', blocker: 'Four attempts without verified progress. Repeated tool failures on T3.' },
    {
      ...trip,
      id: 'T4',
      blocker:
        'Controller stopped repeated investigation without progress on T4. No new authorization requested.',
    },
    { ...trip, id: 'T5', blocker: 'Permission/input needed: private file.' },
  ];
  const a = continueRun(s, '', cwd);
  scheduleTask(a);
  assert.equal(a.workflow.active, 'T3');
  assert.deepEqual(
    a.workflow.tasks.map((v) => v.state),
    ['doing', 'todo', 'blocked'],
  );
});

test('Shelly 667: dashboard and list profile observations cannot impersonate a live runtime', (t) => {
  const { s, current, cwd, verify } = board(t);
  current.state = 'blocked';
  current.proof = [];
  delete current.verifiedCriteria;
  const c = workload(s, current);
  const row = {
    character: 'Aria',
    character_id: 123,
    profile: { name: 'Aria', level: 68, xp: 67452410, online: true },
    runtime: null,
  };
  const report = (rows, op = 'mainframe_get_dashboard', extra = {}) =>
    observation({ success: true, online: true, characters: rows, ...extra }, {}, 'mcp__game__' + op);
  for (const xp of [67452410, 157549593])
    for (const op of ['mainframe_get_dashboard', 'mainframe_list_characters']) {
      row.profile.xp = xp;
      const r = report([row], op);
      profileReading(current, c, r, 2);
      assert.throws(() => verify(r), /running/);
    }
  assert.match(resultsText(s, cwd), /67452410 XP.*157549593 XP.*Not live XP/);
  const named = { ...row, online: true, runtime: { script: 'basic-leveling.js', running: true } };
  assert.doesNotThrow(() => verify(report([named])));
  for (const r of [
    report([row, named]),
    report([{ ...row, runtime: named.runtime }]),
    report([named], undefined, { offline: true }),
    report([{ ...named, runtime: { script: 'basic-leveling.js', running: false } }]),
    report([{ ...named, character: 'Someone else' }]),
    report([{ ...named, profile: { ...row.profile, online: false } }]),
  ])
    assert.throws(() => verify(r), /running/);
});

for (const [i, next] of [
  [670, 'A read-only view showing the script name or slot currently running in the browser client.'],
  [
    671,
    'Provide the active script name or slot shown in the browser CODE runner so I can determine whether basic leveling is already running.',
  ],
])
  test(`Shelly ${i}: an unnamed runtime is not a missing workspace file`, (t) => {
    const { s, current, cwd } = board(t);
    s.workflow.tasks = [current];
    s.workflow.active = current.id;
    s.phase = 'active';
    current.state = 'doing';
    current.proof = [];
    delete current.verifiedCriteria;
    const r = observation(
      { success: true, character: 'Aria', runtime: 'browser', online: true, code_running: true },
      query,
      'mcp__game__browser_code_status',
    );
    finishWorkflow(
      s,
      {
        task: current.id,
        taskResult: 'blocked',
        blocker: { kind: 'uncertain-effect' },
        action: 'The runner did not report its name. Starting could duplicate the active loop.',
        next,
        checks: [],
      },
      [r],
      { cwd, native: true },
    );
    assert.ok(!s.triage);
    assert.equal(s.phase, 'paused');
    assert.match(s.reason, /Active workload identity missing/);
    assert.deepEqual(current.blockedObservations, [r.digest]);
    assert.ok(pauseNotice(s).includes(r.digest));
    const resumed = continueRun(s, '', cwd);
    assert.ok(!resumed.triage);
    assert.equal(resumed.workflow.stage, 'execute');
  });
test('typed uncertainty, user decisions and bare acronyms do not initiate file discovery', () => {
  for (const [kind, next] of [
    ['uncertain-effect', 'Provide API status for worker.js'],
    ['decision', 'Provide a choice between A.md and B.md'],
    ['input', 'Provide the API endpoint'],
    [undefined, 'Provide a CODE runner name'],
  ]) {
    const s = start('Inspect GUIDE');
    assert.ok(blocker(s, { blocker: { kind } }, { next }, { cwd: process.cwd() }).pause);
    assert.ok(!s.triage);
  }
  for (const next of ['Please provide GUIDE', 'Missing file LICENSE', 'Please provide input.md']) {
    const s = start('Inspect GUIDE');
    assert.ok(!blocker(s, { blocker: { kind: 'input' } }, { next }, { cwd: process.cwd() }).pause);
    assert.ok(s.triage);
  }
});

test('Shelly 669: withdrawing an optional activation keeps independent limits, not a grant or success', (t) => {
  const { s, cwd, current, trip } = board(t);
  s.workflow.tasks = [current, trip];
  Object.assign(current, {
    state: 'blocked',
    proof: [],
    identityGap: {
      revision: 2,
      attempt: 1,
      methods: [observer],
      detail: 'CODE reported running without a confirmed matching script.',
    },
    blockedObservations: ['c0f9aab66e61fd86'],
    blocker: 'Active workload identity missing: need a named runner.',
  });
  delete current.verifiedCriteria;
  s.reason = 'No runnable tasks: T24 (0 downstream tasks waiting): ' + current.blocker;
  const x = continueRun(s, 'Cancel T24.', cwd);
  assert.match(x.goal, /Do not deploy or expand permissions/);
  assert.match(x.goal, /keep development tests offline/i);
  assert.doesNotMatch(x.goal, /basic leveling|no duplicate/i);
  assert.ok(!x.workflow.tasks.some((v) => v.id === 'T24'));
  assert.equal(x.workflow.history.at(-1).tasks[0].state, 'blocked');
  assert.ok(x.workflow.tasks.some((v) => v.id === 'T13'));
  assert.match(resultsText(x, cwd), /Withdrawn T24 \(not verified\).*c0f9aab66e61fd86/);
  const notice = pauseNotice(s);
  assert.match(notice, /c0f9aab66e61fd86/);
  assert.match(notice, /\/loop resume Cancel T24\./);
  assert.match(notice, /not verified/i);
  assert.ok(continueRun(s, '', cwd).workflow.tasks.some((v) => v.id === 'T24'));
  delete current.operatorRevision;
  assert.doesNotMatch(pauseNotice(s), /Cancel T24/);
});

test('Shelly 668: an unannotated client bridge is not a duplicate start or a safe observation', (t) => {
  const { s, cwd, current } = board(t);
  s.workflow.active = current.id;
  current.state = 'doing';
  const toolName = 'mcp__game_local__al_state';
  const turn = { task: current.id, seen: [], pages: new Map(), localPages: new Map(), missing: new Set() };
  for (const e of [
    { toolName, input: query },
    { toolName: 'codemode', input: { code: `return await tools.${toolName}(${JSON.stringify(query)})` } },
  ]) {
    const gate = policy(s, e, { cwd }, turn, [{ name: toolName }]);
    assert.match(gate.reason, /not confirmed read-only/);
    assert.ok(!gate.mutating && !gate.pause);
  }
});

test('Shelly 668: resume offers one runner refresh after empty dashboards, not perpetual account polling', async (t) => {
  const { s, cwd, current } = board(t);
  s.workflow.tasks = [current];
  s.workflow.active = current.id;
  current.state = 'doing';
  s.phase = 'active';
  current.proof = [];
  delete current.verifiedCriteria;
  const direct = 'mcp__game__browser_code_status',
    dashboard = 'mcp__game__mainframe_get_dashboard';
  current.identityGap = { revision: 2, attempt: 0, methods: [direct, dashboard] };
  const tools = [dashboard, 'mcp__game__al_bridge_status', 'mcp__game__start_worker', direct].map((name) => ({
    name,
    annotations: { readOnlyHint: true },
  }));
  const routes = workloads.statusRoutes(tools, current, 2);
  assert.deepEqual(routes.statusTools, [direct]);
  assert.deepEqual(routes.refreshTools, [direct]);
  assert.deepEqual(workloads.statusRoutes([{ name: direct }], current, 2).refreshTools, []);
  assert.deepEqual(
    workloads.statusRoutes(tools, { identityGap: { ...current.identityGap, attempt: 1 } }, 2).statusTools,
    [],
  );
  const r = observation({ online: true, characters: [{ character: 'Aria', runtime: null }] }, {}, dashboard);
  const turn = {
    ...routes,
    native: true,
    task: current.id,
    version: 2,
    activation: workload(s, current),
    seen: [r],
    missing: new Set(),
  };
  const tool = checkpointTool(() => ({ s, ctx: { cwd }, turn }));
  const submit = () => {
    turn.checkpointCall = 'cp';
    return tool.execute('cp', {
      result: 'blocked',
      summary: 'Runner unknown',
      next: 'Identify running script to avoid duplicate',
      need: 'uncertain-effect',
    });
  };
  assert.match((await submit()).content[0].text, /refresh mcp__game__browser_code_status once/);
  assert.ok(!turn.proposal);
  assert.match((await submit()).content[0].text, /submitted/);
  assert.equal(turn.proposal.taskResult, 'blocked');
  finishWorkflow(s, turn.proposal, [r], { cwd, native: true });
  assert.equal(s.phase, 'paused');
  assert.match(pauseNotice(s), /runtime: null/);
  assert.match(resultsText(s, cwd), /does not show that the browser runner is stopped/);
});

test('activation checks apply to named workers generally, not a question, a simulation or a prohibition', (t) => {
  const { s, cwd, current } = board(t);
  const applies = (outcome) =>
    criteriaFor(s, { ...current, outcome, operatorRevision: undefined }, cwd).some(
      (c) => c.kind === 'running',
    );
  for (const v of [
    'Start the nightly billing worker.',
    'Launch the live import service.',
    'Run the backup job in the background.',
  ])
    assert.ok(applies(v), v);
  for (const v of [
    'Check whether the service is running.',
    'Do not start the billing worker.',
    'Test what happens when you start the billing worker.',
    'Run the offline simulator script.',
    'Write a script to start the service.',
    'Is the worker running?',
  ])
    assert.ok(!applies(v), v);
  const alt = {
    ...current,
    operatorRevision: undefined,
    outcome: 'Start a script to do basic leveling while development stays offline.',
  };
  assert.equal(criteriaFor(s, alt, cwd).find((c) => c.kind === 'running').subject, 'basic leveling');
  const fresh = revise(
    s,
    'Start the nightly billing worker. First check whether it is already running.',
    cwd,
  );
  const task = fresh.workflow.tasks.find((t) => t.id === fresh.workflow.active);
  const r = observation({ worker: 'nightly-billing', state: 'running' }, {});
  assert.doesNotThrow(() => verifyTask(fresh, task, [r], [r], cwd));
  assert.throws(() => verifyTask(fresh, task, [observation(status)], [], cwd));
});

test('an explicit no-duplicate check survives working reports, does not expand authority, and only a fresh, identified inactive result clears it', (t) => {
  const { s, cwd, current } = board(t);
  current.state = 'doing';
  s.workflow.active = current.id;
  s.phase = 'active';
  const start = { toolName: 'mcp__workspace__start_script', input: { ...query, script: running.script } };
  const gate = (seen, e = start) =>
    policy(s, e, { cwd }, { seen, pages: new Map(), localPages: new Map(), missing: new Set() }, [
      { name: observer, annotations: { readOnlyHint: true } },
    ]);
  for (const seen of [
    [],
    [observation(status)],
    [observation(running)],
    [observation({ ...running, script: 'other', running: false })],
  ]) {
    assert.match(gate(seen).reason, /duplicate|inactive/i);
    assert.ok(!gate(seen, { toolName: observer, input: query }).reason);
  }
  const off = observation({ ...running, running: false });
  assert.ok(!gate([off]).reason);
  assert.ok(gate([off, observation(running)]).reason);
  assert.ok(gate([off], { ...start, input: { ...start.input, character: 'Bob' } }).reason);
  assert.ok(gate([off], { ...start, input: { ...query, script: 'other.js' } }).reason);
  assert.ok(gate([off], { ...start, input: query }).reason);
  assert.ok(gate([off], { ...start, toolName: 'mcp__other__start_script' }).reason);
  assert.ok(gate([off], { ...start, toolName: 'mcp__workspace__start_service' }).reason);
  assert.ok(gate([observation({ ...running, character: 'Bob', running: false })]).reason);
  assert.ok(gate([off], { toolName: 'mcp__workspace__change_inventory', input: query }).reason);
  assert.ok(
    gate([], {
      toolName: 'codemode',
      input: { code: 'return await tools.mcp__workspace__start_worker({});' },
    }).reason,
  );
  assert.ok(gate([], { toolName: 'bash', input: { command: 'node start.cjs' } }).reason);
  assert.ok(
    policy(s, start, { cwd }, { seen: [], pages: new Map(), localPages: new Map() }, [
      { name: start.toolName, annotations: { readOnlyHint: true } },
    ]).reason,
  );
  const revoked = revise(s, 'Do not start live gameplay during development.', cwd);
  assert.ok(
    policy(revoked, start, { cwd }, { seen: [off], pages: new Map(), localPages: new Map() }, []).reason,
  );
});

test('a real status request can use a status check; an unrelated observation cannot verify an operator change', (t) => {
  const { s, current, verify, cwd } = board(t);
  const host = observation(status, query, 'mcp__workspace__get_status');
  current.outcome = s.goalAmendments[0] = 'Is my character online?';
  assert.doesNotThrow(() => verify(host));
  current.outcome = s.goalAmendments[0] = 'Enable scheduled uploads.';
  assert.throws(() => verify(host));
  current.outcome = s.goalAmendments[0] = 'Verify that XP is increasing.';
  assert.throws(() =>
    verify(observation({ character: 'Aria', xp: 12 }), observation({ character: 'Bob', xp: 14 })),
  );
  assert.throws(() =>
    verify(
      observation({ character: 'Aria', xp: 12 }),
      observation({ character: 'Aria', xp: 14 }),
      observation({ character: 'Aria', xp: 1 }),
    ),
  );
  const first = observation({ character: 'Aria', xp: 12 }),
    last = observation({ character: 'Aria', xp: 14 });
  assert.deepEqual(verify(first, host, last).criteria[0].receipts, [first.digest, last.digest]);
  assert.throws(() =>
    verifyTask(s, current, [first, last], [first, last, observation({ character: 'Aria', xp: 12 })], cwd),
  );
});

test('an operator obligation survives a generic task label; unsupported progress cannot pass migration or audit', (t) => {
  const { s, current, cwd, verify } = board(t);
  current.outcome = 'Apply the requested change.';
  assert.throws(() => verify(observation(status)), /running/);
  s.goalAmendments[0] = 'Verify that my character is actively leveling.';
  assert.throws(() => verify(observation(running)), /XP/);
  s.workflow.tasks = [current];
  s.goal = s.originalGoal = s.goalAmendments[0];
  s.workflow.sources = [];
  s.workflow.stage = 'audit';
  s.workflow.active = null;
  const row = observation(status);
  assert.throws(() => verifyAudit(s, [row], [row], cwd));
  const after = continueRun(s, '', cwd);
  assert.equal(after.workflow.tasks[0].state, 'recheck');
  assert.equal(after.workflow.stage, 'execute');
});

test('offline XP numbers cannot stand in for live character progression on resume, verification or audit', (t) => {
  const { s, current, cwd, verify } = board(t);
  assert.throws(() => verify(observation({ script: running.script, running: true }, {})), /running/);
  s.workflow.tasks = [current];
  s.workflow.sources = [];
  s.workflow.stage = 'audit';
  const page = (xp) => ({
    kind: 'browser',
    name: 'snapshot',
    digest: 'page-' + xp,
    page: 3,
    body: 'XP: ' + xp,
    versions: {},
  });
  const offline = [page(5), page(6)];
  s.goal =
    s.originalGoal =
    current.outcome =
    s.goalAmendments[0] =
      'In the offline simulation, verify XP is increasing.';
  const past = verify(...offline);
  current.verifiedCriteria = past.criteria;
  current.proof = offline.map((r) => proofOf(r, 'Simulation result', current.id));
  s.goal =
    s.originalGoal =
    current.outcome =
    s.goalAmendments[0] =
      'Verify that my live character is gaining XP.';
  assert.throws(() => verify(...offline), /XP/);
  assert.throws(() => verify(observation({ xp: 5 }, {}), observation({ xp: 6 }, {})), /XP/);
  for (const invalid of [{ online: false }, { live: false }, { mode: 'offline' }, { simulated: true }])
    assert.throws(
      () => verify(observation({ ...status, xp: 5 }), observation({ ...status, xp: 6, ...invalid })),
      /XP/,
    );
  assert.throws(() => verifyAudit(s, offline, offline, cwd));
  assert.equal(continueRun(s, '', cwd).workflow.tasks[0].state, 'recheck');
  assert.doesNotThrow(() => verify(observation({ ...status, xp: 5 }), observation({ ...status, xp: 6 })));
});

test('a live increase is linked to the named active subject and must survive a fresh audit', (t) => {
  const { s, current, cwd } = board(t);
  s.workflow.tasks = [current];
  s.workflow.sources = [];
  s.workflow.active = current.id;
  s.goal = s.originalGoal = current.outcome = s.goalAmendments[0] = live + ' Verify that XP is increasing.';
  s.phase = 'active';
  current.state = 'doing';
  current.proof = [];
  delete current.verifiedCriteria;
  const measure = (xp) => observation({ ...running, xp });
  const hits = [measure(12), measure(15)];
  finishWorkflow(
    s,
    {
      task: current.id,
      taskResult: 'verified',
      action: 'Identified active script and measured XP gain.',
      checks: hits.map((r) => ({ tool: r.name, id: r.digest, note: 'Measured' })),
    },
    hits,
    { cwd, native: true },
  );
  assert.equal(s.workflow.stage, 'audit', s.next);
  const audit = (...rows) => verifyAudit(s, rows, rows, cwd);
  assert.throws(() => audit(measure(16)));
  assert.throws(() => audit(measure(17), measure(16)));
  assert.doesNotThrow(() => audit(measure(16), measure(17)));
});

test('final audit must freshly confirm the same active subject, and only the proven read-only observation can cross the audit boundary', (t) => {
  const { s, cwd, current } = board(t);
  s.phase = 'active';
  s.workflow.tasks = [current];
  s.workflow.sources = [];
  s.goal = live;
  s.originalGoal = live;
  s.workflow.active = current.id;
  current.state = 'doing';
  current.proof = [];
  delete current.verifiedCriteria;
  const r = observation(running);
  finishWorkflow(
    s,
    {
      task: current.id,
      taskResult: 'verified',
      action: 'Identified active workload, no new start.',
      checks: [{ tool: r.name, id: r.digest, note: 'Active' }],
    },
    [r],
    { cwd, native: true },
  );
  assert.equal(s.workflow.stage, 'audit', s.next);
  const check = (body, args) => {
    const row = observation(body, args);
    return verifyAudit(s, [row], [row], cwd);
  };
  assert.throws(() => check(status));
  assert.throws(() => check({ ...running, running: false }));
  assert.throws(() => check(running, { character: 'Bob' }));
  assert.doesNotThrow(() => check({ ...running, uptime: 5 }));
  const tool = { name: observer, annotations: { readOnlyHint: true } };
  const gate = (e, tools = [tool]) =>
    policy(s, e, { cwd }, { seen: [], localPages: new Map(), pages: new Map() }, tools);
  const call = { toolName: observer, input: query };
  assert.ok(!gate(call).reason);
  assert.ok(gate(call, []).reason);
  assert.ok(gate({ ...call, input: { character: 'Bob' } }).reason);
  assert.ok(gate({ ...call, input: { ...query, filePath: 'out.txt' } }).reason);
  assert.ok(gate({ toolName: 'mcp__workspace__start_worker', input: query }).reason);
  const literal = `return await tools.${observer}(${JSON.stringify(query)});`;
  assert.ok(!gate({ toolName: 'codemode', input: { code: literal } }).reason);
  assert.ok(gate({ toolName: 'codemode', input: { code: literal + ' outside();' } }).reason);
  assert.ok(!JSON.stringify(current.proof).includes('Aria'));
});
