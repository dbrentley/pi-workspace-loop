import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { start, store, hash, receipt, proofOf } from './core.mjs';
import { selectTask, validateTasks, sourcesFor } from './workflow.mjs';
import { registerLoop } from './controller.mjs';

function run(t, configure, native = false) {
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
    checkpoint,
    tools = ['read', 'bash', 'write'],
    serial = 0;
  const hooks = {},
    messages = [],
    notifications = [];
  const ctx = {
    cwd,
    sessionManager: {
      getBranch: () => [],
      getSessionDir: () => cwd,
      getSessionFile: () => path.join(cwd, 'current.jsonl'),
    },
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
        getAllTools: () => (native ? [checkpoint] : []),
        ...(native
          ? {
              registerTool: (tool) => {
                checkpoint = tool;
              },
              getActiveTools: () => [...tools],
              setActiveTools: (names) => {
                tools = names;
              },
            }
          : {}),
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
    tools: () => tools,
    checkpoint: async (result, extra = {}) => {
      const args = { result, summary: 'Measured July in app.txt', ...extra };
      const { gate, event } = call('loop_checkpoint', args);
      assert.ok(!gate?.block, gate?.reason);
      return checkpoint.execute(event.toolCallId, args);
    },
  };
}
const report = {
  task: 'T1',
  taskResult: 'verified',
  action: 'Saved app.txt',
  checks: [{ tool: 'read', match: 'July', note: 'Read app.txt' }],
};

// Synthetic reconstruction of the iteration-568 failure shape. No copied
// checkpoint, commands, live connection, game workspace or actual Pi log.
test('field shape: 12 previous-session holds, two source roles, eleven verified, thirteen waiting on one offline root', async (t) => {
  const f = run(
    t,
    (s, cwd) => {
      const goal = 'Follow SPEC.md. Inspect COVERAGE.md first. Keep COVERAGE.md current. Do not deploy.';
      const live = 'Check the live runner.',
        second = 'Check live inventory.';
      Object.assign(s, {
        i: 568,
        goal,
        originalGoal: goal,
        goalVersion: 2,
        goalAmendments: [live, second],
        reason: 'No runnable tasks: T2',
        requirements: [],
      });
      const put = (p, text) => writeFileSync(path.join(cwd, p), text);
      put('SPEC.md', 'Run an offline trip fixture.');
      put('COVERAGE.md', 'No unsupported events enabled.');
      const board = s.workflow,
        verified = new Set([1, 3, 6, 7, 8, 9, 10, 14, 15, 23, 25]);
      board.sources = sourcesFor(goal, cwd);
      assert.equal(board.sources.length, 2);
      const r = receipt('read', { content: [{ type: 'text', text: 'July' }] }, { path: 'app.txt' }, cwd);
      board.tasks = Array.from({ length: 27 }, (_, index) => {
        const n = index + 1,
          id = 'T' + n;
        const task = {
          id,
          outcome: 'Check ' + id,
          requirement: 'Check version',
          acceptance: 'Inspect app.txt',
          state: 'todo',
          dependsOn: [],
          proof: [],
        };
        if (verified.has(n))
          return {
            ...task,
            state: 'verified',
            proof: [proofOf(r, 'Observed July', id)],
            verifiedCriteria: [{ kind: 'file', path: 'app.txt', receipts: [r.digest] }],
          };
        if (n === 2)
          return {
            ...task,
            state: 'blocked',
            blocker: 'Repeated replay attempts; use a different verification route for T2.',
            acceptance:
              'An offline fixture observes travel and reward. Unsupported cases are named in COVERAGE.md.',
            detours: 2,
            reassessed: true,
          };
        if (n === 24 || n === 27)
          return {
            ...task,
            state: 'blocked',
            operatorRevision: n === 24 ? 1 : 2,
            outcome: n === 24 ? live : second,
            blocker: 'Stop the loop to inspect a live service.',
          };
        return { ...task, dependsOn: ['T2'] };
      });
      const archive = [{ type: 'session', cwd, id: 'old' }],
        operations = [];
      const add = (message) =>
        archive.push({ type: 'message', message, id: String(archive.length), parentId: archive.at(-1).id });
      const hold = (tool, id) =>
        operations.push({ id: hash(id).slice(0, 16), iteration: 520, result: 'returned', tool });
      add({ role: 'user', content: [{ type: 'text', text: `[pi-loop ${s.id} 520]\nOld session` }] });
      for (let i = 0; i < 11; i++) {
        const name = i < 6 ? 'codemode' : 'bash',
          id = 'old-' + i;
        const args =
          i < 6 ? { code: 'opaque example ' + i } : { command: `node prior-${i}.js private-value` };
        hold(name, id);
        add({ role: 'assistant', content: [{ type: 'toolCall', name, id, arguments: args }] });
        const result = { role: 'toolResult', toolName: name, toolCallId: id, isError: false };
        if (i === 0) {
          hold('bash', 'child');
          result.nestedCalls = {
            complete: true,
            calls: [
              {
                id: 'child',
                name: 'bash',
                status: 'ok',
                arguments: { command: 'node prior-nested.js private-value' },
              },
            ],
          };
        }
        add(result);
      }
      put('older.jsonl', archive.map((row) => JSON.stringify(row)).join('\n'));
      s.quarantine = { journal: { operations, paths: [], opaque: true }, finding: 'Past effects unknown.' };
    },
    true,
  );
  await f.cmd('resume');
  const prompt = f.enter();
  assert.match(prompt, /OFFLINE TASK T2/);
  assert.doesNotMatch(prompt, /Check live inventory|Check the live runner|Stop the loop/);
  assert.equal(f.s.quarantine.journal.operations.length, 12);
  assert.ok(f.s.quarantine.journal.operations.every((o) => o.fingerprint));
  assert.equal(f.history().filter((e) => e.kind === 'bound-guard').length, 12);
  assert.doesNotMatch(JSON.stringify(f.s), /private-value|opaque example/);
  assert.equal(f.s.workflow.tasks.filter((t) => t.state === 'verified').length, 11);
  assert.equal(f.s.workflow.tasks.filter((t) => t.state === 'todo').length, 13);
  assert.ok(f.call('bash', { command: 'node prior-nested.js a' }).gate.block);
  f.tool('read', { path: 'app.txt' }, 'July');
  f.tool(
    'bash',
    {
      command:
        'wc -l SPEC.md; git status --short --untracked-files=no; rg -n reward COVERAGE.md | cut -c1-167',
    },
    'Read-only summary',
  );
  f.tool(
    'edit',
    {
      path: 'COVERAGE.md',
      edits: [{ oldText: 'No unsupported events enabled.', newText: 'Check travel next.' }],
    },
    'Edited',
  );
  f.write('COVERAGE.md', 'Check travel next.');
  f.tool('read', { path: 'COVERAGE.md' }, 'Check travel next.');
  const claim = await f.checkpoint('verified');
  assert.match(claim.content[0].text, /Behavior requires/);
  const handoff = await f.checkpoint('working', {
    summary: 'Recorded the outstanding offline cases.',
    next: 'Verify travel and matching reward separately.',
  });
  assert.match(handoff.content[0].text, /submitted/);
  f.settle();
  assert.equal(f.s.phase, 'active');
  assert.equal(f.s.workflow.active, 'T2');
  assert.equal(f.s.workflow.tasks.filter((t) => t.state === 'verified').length, 11);
  assert.equal(f.s.workflow.tasks.filter((t) => t.state === 'blocked').length, 2);
  assert.equal(f.s.quarantine.journal.operations.length, 12);
  assert.match(f.enter(), /Verify travel and matching reward/);
});

test('native: invalid claims correct in place, a valid proposal fences siblings, then stale evidence fails on settlement', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  assert.match(f.enter(), /loop_checkpoint/);
  assert.ok(f.tools().includes('loop_checkpoint'));
  assert.match((await f.checkpoint('verified')).content[0].text, /Not accepted/);
  f.tool('read', { path: 'app.txt' }, 'July');
  assert.match((await f.checkpoint('verified', { evidence: ['unknown'] })).content[0].text, /stale evidence/);
  assert.equal((await f.checkpoint('verified')).terminate, true);
  assert.ok(f.call('write', { path: 'app.txt', content: 'late' }).gate.block);
  assert.equal(f.s.workflow.tasks[0].state, 'doing');
  f.write('app.txt', 'August');
  f.settle();
  assert.equal(f.s.workflow.tasks[0].state, 'doing');
  assert.equal(f.s.stalls, 1);
  assert.ok(!f.history().some((e) => e.kind === 'verified'));
  await f.cmd('pause');
  assert.deepEqual(f.tools(), ['read', 'bash', 'write']);
});
test('native: handoff retains versioned readings for the same task, never for final audit; usage survives reload', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  f.enter();
  const read = f.tool('read', { path: 'app.txt' }, 'July');
  const id = /Loop receipt (\w+)/.exec(read.content.at(-1).text)[1];
  f.emit('message_end', {
    message: {
      role: 'assistant',
      stopReason: 'toolUse',
      content: [],
      usage: { input: 900, output: 120, cacheRead: 280, totalTokens: 1300 },
    },
  });
  await f.checkpoint('working', { next: 'Confirm the delivery format.' });
  f.settle();
  assert.equal(f.s.workflow.tasks[0].usage.totalTokens, 1300);
  const prompt = f.enter();
  assert.ok(prompt.includes(id));
  assert.match(prompt, /Last checkpoint.*July/);
  const done = await f.checkpoint('verified', { evidence: [id] });
  assert.match(done.content[0].text, /submitted/);
  f.settle();
  assert.equal(f.s.workflow.stage, 'audit');
  const audit = f.enter();
  assert.match(audit, /FINAL AUDIT/);
  assert.ok(!audit.includes('read IDs retained'));
  assert.match((await f.checkpoint('complete', { evidence: [id] })).content[0].text, /Not accepted/);
  f.tool('read', { path: 'app.txt' }, 'July');
  await f.checkpoint('complete');
  f.settle();
  assert.equal(f.s.phase, 'complete');
  assert.deepEqual(f.tools(), ['read', 'bash', 'write']);
  f.emit('session_shutdown');
  f.launch();
  await f.cmd('results');
  assert.match(f.notifications.at(-1), /1,300 tokens/);
});
test('native: a blocked method is not a human decision; an actual permission boundary releases independent work', async (t) => {
  const f = run(
    t,
    (s) => {
      s.workflow.tasks.push({
        ...s.workflow.tasks[0],
        id: 'T2',
        state: 'todo',
        outcome: 'Check independent notes',
        acceptance: 'Read notes.txt',
      });
    },
    true,
  );
  await f.cmd('resume');
  f.enter();
  const denied = await f.checkpoint('blocked', { next: 'Try using a different tool.' });
  assert.match(denied.content[0].text, /Not accepted/);
  const boundary = await f.checkpoint('blocked', {
    summary: 'Awaiting write permission',
    need: 'permission',
    next: 'Permission to change the locked calendar is required.',
  });
  assert.match(boundary.content[0].text, /submitted/);
  f.settle();
  assert.equal(f.s.phase, 'active');
  assert.equal(f.s.workflow.tasks[0].state, 'blocked');
  const prompt = f.enter();
  assert.match(prompt, /CURRENT TASK T2/);
  assert.doesNotMatch(prompt, /locked calendar/);
});
test('native: amendments and pause win even after a successful preview', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  f.enter();
  f.tool('read', { path: 'app.txt' }, 'July');
  await f.checkpoint('verified');
  f.emit('input', { source: 'rpc', streamingBehavior: 'steer', text: 'Keep all changes offline.' });
  f.settle('', 'error', '401 Unauthorized');
  assert.equal(f.s.goalVersion, 1);
  assert.equal(f.s.phase, 'active');
  assert.equal(f.s.workflow.tasks[0].state, 'doing');
  assert.ok(!f.s.retry);
  assert.match(f.enter(), /Keep all changes offline/);
  f.tool('read', { path: 'app.txt' }, 'July');
  await f.checkpoint('verified');
  await f.cmd('pause');
  f.settle();
  assert.equal(f.s.phase, 'paused');
  assert.ok(!f.history().some((e) => e.kind === 'verified'));
});
test('native: a read loop yields the receipt for reporting, not another full investigation', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  f.enter();
  for (let n = 0; n < 4; n++) f.tool('read', { path: 'app.txt' }, 'July');
  assert.ok(f.call('read', { path: 'app.txt' }).gate.terminate);
  f.settle();
  assert.equal(f.s.phase, 'active');
  assert.equal(f.s.reportRepair, true);
  assert.match(f.enter(), /REPORT REPAIR ONLY/);
  assert.match((await f.checkpoint('verified')).content[0].text, /submitted/);
  f.settle();
  assert.equal(f.s.workflow.stage, 'audit');
});
test('native: neither text JSON nor nested or parallel checkpoints can bypass the active tool', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  f.enter();
  f.tool('read', { path: 'app.txt' }, 'July');
  const call = {
    toolName: 'loop_checkpoint',
    input: { result: 'verified', summary: 'July' },
    toolCallId: 'test',
  };
  f.emit('turn_start');
  assert.ok(f.emit('tool_call', { ...call, parentToolCallId: 'outer' }).block);
  f.emit('message_end', {
    message: {
      role: 'assistant',
      stopReason: 'toolUse',
      content: [{ type: 'toolCall' }, { type: 'toolCall' }],
    },
  });
  assert.ok(f.emit('tool_call', call).block);
  f.settle(report);
  assert.equal(f.s.workflow.tasks[0].state, 'doing');
  assert.ok(!f.history().some((e) => e.kind === 'verified'));
});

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
