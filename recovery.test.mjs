import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { start, store, hash } from './core.mjs';
import { selectTask, validateTasks } from './workflow.mjs';
import { registerLoop } from './controller.mjs';

function run(t, configure) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1800000000000 });
  const cwd = mkdtempSync(path.join(tmpdir(), 'loop-recover-')),
    open = () => store(cwd, path.join(cwd, 'state'));
  const write = (p, body) => writeFileSync(path.join(cwd, p), body);
  write('notes.txt', 'Helpful note');
  write('app.txt', 'July');
  const db = open(),
    s = start('Create app.txt', null, null, cwd);
  s.phase = 'paused';
  s.inFlight = false;
  s.workflow = {
    stage: 'execute',
    sources: [],
    reason: 'test',
    route: 'specified',
    tasks: validateTasks([
      {
        id: 'T1',
        outcome: 'Create app.txt',
        requirement: 'Save app.txt',
        acceptance: 'Read app.txt',
        dependsOn: [],
      },
    ]),
  };
  configure?.(s, cwd);
  selectTask(s.workflow);
  db.put(s);
  let cmd,
    serial = 0;
  const hooks = {},
    messages = [],
    notifications = [];
  const ctx = {
    cwd,
    isIdle: () => true,
    hasPendingMessages: () => false,
    abort() {},
    ui: { notify: (v) => notifications.push(v) },
  };
  const emit = (name, e = {}) => hooks[name]?.(e, ctx);
  const launch = () => {
    registerLoop(
      {
        on: (type, h) => (hooks[type] = h),
        registerCommand: (_, c) => (cmd = (x) => c.handler(x, ctx)),
        sendUserMessage: (m) => messages.push(m),
        getAllTools: () => [],
      },
      open,
    );
    emit('session_start');
  };
  launch();
  t.after(() => {
    emit('session_shutdown');
    db.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  const enter = (ms = 350) => {
    t.mock.timers.tick(ms);
    const prompt = messages.shift();
    assert.ok(prompt, JSON.stringify(db.get().reason));
    emit('before_agent_start', { prompt });
    return prompt;
  };
  const settle = (body = '', stopReason = 'stop', errorMessage = '') => {
    emit('message_end', {
      message: {
        role: 'assistant',
        stopReason,
        errorMessage,
        content: [{ type: 'text', text: typeof body === 'string' ? body : JSON.stringify(body) }],
      },
    });
    emit('agent_settled', { aborted: false });
  };
  function call(toolName, input) {
    emit('turn_start');
    const event = { toolName, input, toolCallId: 'op' + ++serial };
    return { event, gate: emit('tool_call', event) };
  }
  function tool(name, input, body, isError = false) {
    const { gate, event } = call(name, input);
    assert.ok(!gate?.block, gate?.reason);
    return emit('tool_result', { ...event, isError, content: [{ type: 'text', text: body }] });
  }
  return {
    get s() {
      return db.get();
    },
    launch,
    emit,
    write,
    enter,
    settle,
    call,
    tool,
    cmd: (x) => cmd(x),
    messages,
    notifications,
    history: () => db.history(s.id, 1000),
  };
}
const report = {
  task: 'T1',
  taskResult: 'verified',
  action: 'Saved app.txt',
  checks: [{ tool: 'read', match: 'July', note: 'Read app.txt' }],
};

test('01/05: a valid report cannot forget a failed operation; replay guarded across reload, unrelated work allowed', async (t) => {
  const f = run(t);
  await f.cmd('resume');
  f.enter();
  f.tool('bash', { command: 'node change.cjs' }, 'partial', true);
  f.tool('read', { path: 'notes.txt' }, 'Helpful note');
  f.settle({
    ...report,
    taskResult: 'working',
    remaining: 'Read app.txt',
    checks: [{ tool: 'read', match: 'Helpful', note: 'Read notes' }],
  });
  assert.equal(f.s.pendingEffects.operations[0].result, 'error');
  assert.match(f.enter(), /READ-ONLY RECOVERY/);
  f.settle('External effects unknown');
  assert.ok(f.s.quarantine);
  await f.cmd('pause');
  f.emit('session_shutdown');
  f.launch();
  await f.cmd('resume');
  f.enter();
  assert.ok(f.call('bash', { command: 'node change.cjs' }).gate?.block);
  assert.ok(!f.call('bash', { command: 'pwd' }).gate?.block);
  assert.ok(f.history().some((e) => e.kind === 'result' && e.data.result === 'error'));
});
test('a prerequisite edit cannot lose the dispatch owner of later intents or verify a stale turn', async (t) => {
  const f = run(t, (s) => {
    const first = s.workflow.tasks[0];
    Object.assign(first, {
      state: 'verified',
      verifiedCriteria: [{ kind: 'file', path: 'app.txt' }],
      proof: [{ tool: 'read', path: 'app.txt', versions: { 'app.txt': hash('July') } }],
    });
    s.workflow.tasks.push({ ...first, id: 'T2', dependsOn: ['T1'], state: 'todo', proof: [] });
  });
  await f.cmd('resume');
  assert.match(f.enter(), /CURRENT TASK T2/);
  for (const path of ['app.txt', 'notes.txt']) f.tool('write', { path, content: 'August' }, 'written');
  const intents = f.history().filter((e) => e.kind === 'intent');
  assert.deepEqual(
    intents.map((e) => e.data.task),
    ['T2', 'T2'],
  );
  assert.deepEqual(f.s.workflow.tasks[1].touched, ['app.txt', 'notes.txt']);
  f.settle({ ...report, task: 'T2' });
  assert.equal(f.s.stalls, 0);
  assert.match(f.enter(), /CURRENT TASK T1/);
});

test('1.5 recovery shows no retired flag and moves past six returned shell calls without replay or completion', async (t) => {
  const f = run(t, (s) => {
    s.i = 6;
    s.reason = 'Read-only recovery: no pending files.';
    s.next = 'Unknown effects remain unacknowledged. Review before /loop resume --reconciled';
    s.workflow.stage = 'audit';
    Object.assign(s.workflow.tasks[0], {
      state: 'verified',
      acceptance: 'Opening app.html in a browser and clicking starts the game.',
      proof: [{ tool: 'read', path: 'app.html', id: 'legacy' }],
    });
    s.pendingEffects = {
      paths: [],
      opaque: true,
      operations: Array.from({ length: 6 }, (_, i) => ({
        tool: 'bash',
        iteration: 5,
        id: 'old' + i,
        result: 'returned',
      })),
    };
  });
  await f.cmd('status');
  await f.cmd('results');
  assert.doesNotMatch(f.notifications.join('\n'), /--reconciled/);
  assert.match(f.s.next, /--reconciled/); // status was not a checkpoint edit
  await f.cmd('resume');
  assert.match(f.enter(), /READ-ONLY RECOVERY/);
  f.settle('No pending file targets.');
  assert.equal(f.s.phase, 'active');
  assert.equal(f.s.pendingEffects, null);
  let held = 0;
  for (let q = f.s.quarantine; q; q = q.previous) held += q.journal.operations.length;
  assert.equal(held, 6);
  assert.match(f.enter(), /RECHECK T1/);
  assert.ok(f.call('bash', { command: 'node change.js' }).gate?.block);
  assert.ok(!f.history().some((v) => ['intent', 'verified', 'complete'].includes(v.kind)));
});

test('a mid-dispatch dependency change cannot reintroduce old takeover context or widen offline authority', async (t) => {
  const f = run(t, (s) => {
    const root = s.workflow.tasks[0];
    Object.assign(root, {
      state: 'verified',
      verifiedCriteria: [{ kind: 'file', path: 'app.txt' }],
      proof: [{ tool: 'read', path: 'app.txt', versions: { 'app.txt': hash('July') } }],
    });
    s.workflow.tasks.push({
      ...root,
      id: 'T2',
      state: 'todo',
      proof: [],
      dependsOn: ['T1'],
      acceptance: 'An offline fixture tests the saved file.',
    });
  });
  await f.cmd('resume');
  const prompt = f.enter();
  assert.match(prompt, /OFFLINE TASK T2/);
  f.tool('write', { path: 'app.txt', content: 'August' }, 'written');
  assert.equal(f.s.workflow.active, null);
  assert.ok(f.call('mcp__remote__read', {}).gate?.block);
  const user = (content) => ({ role: 'user', content });
  const result = f.emit('context', { messages: [user('Old takeover instruction'), user(prompt)] });
  assert.deepEqual(result.messages, [user(prompt)]);
});

test('unknown cancellation stays paused, records which signal fired and never attributes it to the user', async (t) => {
  const f = run(t, (s) => Object.assign(s, { reason: 'Interrupted by user.', inFlight: true }));
  await f.cmd('status');
  assert.doesNotMatch(f.notifications.at(-1), /by user/i);
  assert.match(f.notifications.at(-1), /cancellation source was not reported/i);
  assert.equal(f.s.reason, 'Interrupted by user.', 'status must not change an older checkpoint');
  await f.cmd('resume');
  f.enter();
  // The transcript alone showed an aborted message. A concurrent Pi run
  // cancellation takes precedence and leaves the dispatch open for inspection.
  f.emit('message_end', {
    message: { role: 'assistant', stopReason: 'aborted', errorMessage: 'Operation aborted', content: [] },
  });
  f.emit('agent_settled', { aborted: true });
  assert.equal(f.s.phase, 'paused');
  assert.equal(f.s.inFlight, true);
  assert.doesNotMatch(f.s.reason, /by user/i);
  assert.equal(f.history().findLast((e) => e.kind === 'interrupted').data.via, 'agent_settled');
  t.mock.timers.tick(60000);
  assert.equal(f.messages.length, 0);
  await f.cmd('resume');
  f.enter();
  f.settle('', 'aborted', 'Operation aborted');
  assert.equal(f.s.phase, 'paused');
  assert.equal(f.s.inFlight, false);
  assert.doesNotMatch(f.s.reason, /by user/i);
  assert.equal(f.history().findLast((e) => e.kind === 'interrupted').data.via, 'assistant');
  await f.cmd('resume');
  f.enter();
  await f.cmd('pause');
  assert.match(f.s.reason, /Paused by user/);
});

test('06: transport errors back off without work stalls, stop cancels the retry', async (t) => {
  const f = run(t);
  await f.cmd('resume');
  f.enter();
  for (let i = 0; i < 6; i++) {
    f.settle('', 'error', 'Connection error.: connect ECONNREFUSED 127.0.0.1:8095');
    const s = f.s;
    assert.equal(s.phase, 'active');
    assert.equal(s.stalls, 0);
    assert.equal(s.retry.kind, 'transport');
    assert.ok(s.retry.at - Date.now() >= 1000);
    if (i < 5) f.enter(s.retry.at - Date.now() + 500);
  }
  await f.cmd('stop');
  t.mock.timers.tick(3600000);
  assert.equal(f.s.phase, 'stopped');
  assert.deepEqual(f.messages, []);
});
test('06: rate limiting honors retry-after, context overflow reduces context, credential failure asks rather than loops', async (t) => {
  const f = run(t);
  await f.cmd('resume');
  f.enter();
  f.settle('', 'error', '429 rate limited; retry-after: 75');
  assert.equal(f.s.retry.kind, 'rate-limit');
  assert.ok(f.s.retry.at - Date.now() >= 75000);
  f.enter(76000);
  f.settle('', 'error', 'context window exceeded');
  assert.ok(f.s.contextPressure > 0);
  f.enter(5000);
  f.settle('', 'error', '401 Unauthorized; Bearer hidden-token');
  assert.equal(f.s.phase, 'paused');
  assert.ok(!JSON.stringify(f.s).includes('hidden-token'));
});
test('06/13: a truncated response requests only a report; stale cached evidence cannot pass', async (t) => {
  const f = run(t);
  await f.cmd('resume');
  f.enter();
  f.tool('read', { path: 'app.txt' }, 'July');
  f.settle('{', 'length');
  assert.equal(f.s.stalls, 0);
  assert.match(f.enter(), /REPORT REPAIR ONLY/);
  assert.ok(f.call('write', { path: 'app.txt', content: 'again' }).gate?.block);
  f.write('app.txt', 'Changed');
  f.settle(report);
  assert.equal(f.s.workflow.stage, 'execute');
});
test('13: report-only repair retains still-current proof without repeating successful work', async (t) => {
  const f = run(t);
  await f.cmd('resume');
  f.enter();
  f.tool('read', { path: 'app.txt' }, 'July');
  f.settle('bad JSON');
  assert.match(f.enter(), /REPORT REPAIR ONLY/);
  f.settle(report);
  assert.equal(f.s.workflow.stage, 'audit');
});
test('15/16: missing interrupted creation can continue, but an unrelated read cannot advance verification', async (t) => {
  const f = run(t);
  await f.cmd('resume');
  f.enter();
  f.call('write', { path: 'new.txt', content: 'not dispatched' });
  await f.cmd('pause');
  f.emit('agent_settled', { aborted: true });
  await f.cmd('resume');
  f.enter();
  f.tool('read', { path: 'app.txt' }, 'July');
  f.settle(report);
  assert.equal(f.s.workflow.stage, 'execute');
  assert.equal(f.s.phase, 'active');
  f.enter();
  f.tool('read', { path: 'new.txt' }, 'ENOENT', true);
  assert.equal(f.s.phase, 'active');
  assert.equal(f.s.pendingEffects.paths.length, 0);
});
test('03: explicit pause by steering is authoritative, status question does not invent work', async (t) => {
  const f = run(t);
  await f.cmd('resume');
  f.enter();
  const steer = (text) => f.emit('input', { source: 'rpc', streamingBehavior: 'steer', text });
  steer('Where are we?');
  assert.equal(f.s.workflow.tasks.length, 1);
  steer('Pause the loop while I fix inventory. I will resume it myself.');
  assert.equal(f.s.phase, 'paused');
  f.emit('agent_settled', { aborted: true });
  t.mock.timers.tick(5000);
  assert.deepEqual(f.messages, []);
});
