import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { start, store, hash, receipt, proofOf } from './core.mjs';
import { selectTask, validateTasks, sourcesFor } from './workflow.mjs';
import { registerLoop } from './controller.mjs';
import { canvasProbe, visualChecks, pixelRows } from './visual.mjs';
import { chargeRoute, observeUI } from './ui-routes.mjs';
import { operationGuard } from './recovery.mjs';
import * as evidence from './evidence.mjs';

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
    model: { input: ['text', 'image'] },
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
// One Pi turn is one provider response and its whole tool batch, NOT one
// loop iteration. Finalize every member before requesting the next response.
function batch(f, n, specs, tokens = 15000) {
  f.emit('turn_start', { turnIndex: n });
  const calls = specs.map(([toolName, input], i) => ({ toolName, input, toolCallId: `b${n}_${i}` }));
  const message = {
    role: 'assistant',
    stopReason: 'toolUse',
    content: calls.map((e) => ({ type: 'toolCall', name: e.toolName, id: e.toolCallId, arguments: e.input })),
    usage: tokens && { input: tokens - 300, output: 100, cacheRead: 200, totalTokens: tokens },
  };
  f.emit('message_end', { message });
  const gates = calls.map((e) => f.emit('tool_call', e));
  const toolResults = calls.map((e, i) => {
    const result = { ...e, isError: !!specs[i][3], content: [{ type: 'text', text: specs[i][2] }] };
    if (gates[i]?.block) return { ...result, isError: true, content: [] };
    return { ...result, ...f.emit('tool_result', result) };
  });
  const end = { turnIndex: n, message, messageEntryId: `b${n}`, toolResults };
  f.emit('turn_end', end);
  return { gates, toolResults, end, terminated: gates.every((g) => g?.terminate) };
}
const lines = Array.from({ length: 600 }, (_, n) => `line ${n}: shared text ${'abc'.repeat(20)}`);
function range(offset, limit, path = 'reference.md') {
  return ['read', { path, offset, limit }, lines.slice(offset - 1, offset - 1 + limit).join('\n')];
}
function advice(f, prompt) {
  const messages = [{ role: 'user', content: prompt }];
  return JSON.stringify(f.emit('context', { messages })?.messages?.slice(1) || []);
}

test('field shape: overlapping reads and changing shell searches cannot consume 354 turns without a checkpoint', async (t) => {
  const f = run(
    t,
    (s) => {
      s.i = 568;
      s.workflow.tasks[0].detours = 2;
    },
    true,
  );
  for (const p of ['reference.md', 'source.js', 'progress.md']) f.write(p, lines.join('\n'));
  await f.cmd('resume');
  const prompt = f.enter();
  let warned = false,
    stop = 0;
  for (let i = 1; i <= 354; i++) {
    const specs = [
      range(1 + (i % 6), 48),
      range(3 + (i % 8), 42, 'source.js'),
      range(1 + (i % 7), 38, 'progress.md'),
      range(2 + (i % 5), 40),
      ['bash', { command: `rg -n line source.js | head -${i}; git status --short` }, `hits: ${i}`],
    ];
    if (i % 5 === 0) specs.push(range(100 + i, 1)); // small novelty must not reset the watchdog
    const result = batch(f, i, specs);
    if (result.terminated) {
      stop = i;
      break;
    }
    assert.ok(!JSON.stringify(result.toolResults).includes('Loop receipt'));
    if (i <= 20) warned ||= /change approach/i.test(advice(f, prompt));
  }
  assert.ok(stop > 4 && stop < 20, `terminated at ${stop || 'no point in 354 batches'}`);
  t.diagnostic(
    `Fenced batch ${stop} of 354; ${f.s.activity.overlap}% read overlap; ${f.s.usage.totalTokens} synthetic tokens.`,
  );
  assert.ok(warned);
  assert.equal(f.s.i, 569);
  assert.equal(f.s.usage.totalTokens, stop * 15000);
  assert.equal(f.s.activity.calls, 5 * (stop - 1) + Math.floor((stop - 1) / 5));
  assert.ok(f.s.activity.overlap > 75);
  assert.equal(f.history().filter((e) => e.kind === 'focus').length, 1);
  assert.equal(f.history().filter((e) => e.kind === 'yield').length, 1);
  assert.doesNotMatch(JSON.stringify(f.history()), /shared text|source\.js|git status/);
  f.emit('agent_settled');
  assert.equal(f.s.phase, 'active');
  assert.equal(f.s.reportRepair, false);
  assert.ok(!f.s.pendingEffects && !f.s.quarantine && !f.s.workflow.tasks[0].proof.length);
  const next = f.enter();
  assert.match(next, /change approach/i);
  assert.match(next, /reference\.md/);
  assert.match(next, /Read app\.txt/);
  assert.match((await f.checkpoint('verified')).content[0].text, /Not accepted/);
  f.tool('read', { path: 'app.txt' }, 'July');
  assert.match((await f.checkpoint('verified')).content[0].text, /submitted/);
  f.settle();
  assert.equal(f.s.workflow.stage, 'audit');
});

test('live usage is durable once per response through duplicate boundaries, pause and reload', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  f.enter();
  const { end } = batch(f, 1, [['read', { path: 'app.txt' }, 'July']]);
  f.emit('turn_end', end);
  assert.ok(f.s.inFlight);
  assert.equal(f.s.usage?.totalTokens, 15000);
  assert.equal(f.s.workflow.tasks[0].usage.totalTokens, 15000);
  await f.cmd('status');
  assert.match(f.notifications.at(-1), /15,000 tokens reported by Pi \(200 cached input\)/);
  assert.match(f.notifications.at(-1), /1 response.*1 read/i);
  f.emit('turn_start');
  f.emit('message_end', { message: { ...end.message, usage: { input: 100, output: 5 } } });
  assert.equal(f.s.usage.totalTokens, 15105); // even while the next tool is outstanding
  await f.cmd('pause');
  f.emit('agent_settled', { aborted: true });
  f.emit('session_shutdown');
  f.launch();
  assert.equal(f.s.usage.totalTokens, 15105);
  assert.equal(
    f
      .history()
      .filter((e) => e.kind === 'usage')
      .reduce((n, e) => n + e.data.totalTokens, 0),
    15105,
  );
  assert.equal(f.s.reason, 'Paused by user.');
});

test('new ranges, changed text and real checks are not an iteration or token cap', async (t) => {
  const f = run(t, null, true);
  f.write('reference.md', lines.join('\n'));
  f.write('case.cjs', 'console.log(42)');
  await f.cmd('resume');
  const prompt = f.enter();
  for (let i = 0; i < 60; i++) {
    const result = batch(f, i, [range(i * 9 + 1, 10)], 50000);
    assert.ok(!result.gates[0]?.block);
  }
  for (let i = 60; i < 82; i++) {
    f.write('app.txt', 'July ' + i);
    assert.ok(!batch(f, i, [['read', { path: 'app.txt' }, 'July ' + i]]).gates[0]?.block);
  }
  assert.doesNotMatch(advice(f, prompt), /change approach/i);
  assert.ok(!f.history().some((e) => e.kind === 'focus' || e.kind === 'yield'));
  assert.equal(f.s.activity?.responses, 82);
  assert.ok(f.s.activity.overlap < 12);
});

test('one small new read between large repeated batches does not erase the investigation', async (t) => {
  const f = run(t, null, true);
  f.write('reference.md', lines.join('\n'));
  await f.cmd('resume');
  f.enter();
  let stop;
  for (let i = 1; i <= 40; i++) {
    const specs =
      i % 2
        ? [range(1 + (i % 6), 48), ['bash', { command: `wc -l reference.md; echo ${i}` }, '600']]
        : [range(100 + i, 1)];
    if (batch(f, i, specs).terminated) {
      stop = i;
      break;
    }
  }
  assert.ok(stop && stop < 30);
  assert.ok(f.s.activity.overlap > 80);
});

test('legitimate browser observations and source navigation can continue while an unchanged snapshot loop cannot', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  f.enter();
  const snapshot = (n, state) => [
    'mcp__chrome_devtools__take_snapshot',
    { pageId: 1 },
    `uid=${n}_4 StaticText: ${state}`,
  ];
  for (let i = 0; i < 20; i++) {
    batch(f, 2 * i, [['mcp__chrome_devtools__click', { pageId: 1, uid: `${i}_3` }, 'Clicked']]);
    assert.ok(!batch(f, 2 * i + 1, [snapshot(i, `Step ${i}`)]).terminated);
  }
  assert.ok(!f.history().some((e) => e.kind === 'focus'));
  let stop;
  for (let i = 40; i < 60; i++)
    if (batch(f, i, [snapshot(i, 'Step 19')]).terminated) {
      stop = i;
      break;
    }
  assert.ok(stop);
});

test('new direct checks and changed artifacts release focus; a new command spelling or no-op write does not', async (t) => {
  const f = run(t, null, true);
  f.write('case.cjs', 'console.log(42)');
  await f.cmd('resume');
  const prompt = f.enter();
  for (let i = 0; i < 5; i++) batch(f, i, [['bash', { command: `wc -l app.txt; echo ${i}` }, '1']]);
  assert.match(advice(f, prompt), /change approach/i);
  batch(f, 5, [['bash', { command: 'node case.cjs' }, '42']]);
  assert.doesNotMatch(advice(f, prompt), /change approach/i);
  for (let i = 6; i < 10; i++) batch(f, i, [['bash', { command: `node ./case.cjs arg${i}` }, '42']]);
  assert.equal(f.s.activity.checks, 1);
  assert.match(advice(f, prompt), /change approach/i);
  batch(f, 10, [['write', { path: 'app.txt', content: 'July' }, 'wrote']]);
  assert.equal(f.s.activity.changes, 0);
  assert.match(advice(f, prompt), /change approach/i);
  // A no-op still touched the file. A second full write requires readback.
  assert.match(f.call('write', { path: 'app.txt', content: 'July!' }).gate.reason, /already changed/);
  f.tool('read', { path: 'app.txt' }, 'July');
  const { event, gate } = f.call('write', { path: 'app.txt', content: 'July!' });
  assert.ok(!gate);
  f.emit('message_end', {
    message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall' }] },
  });
  f.write('app.txt', 'July!');
  f.emit('tool_result', { ...event, content: [] });
  f.emit('turn_end');
  assert.equal(f.s.activity.changes, 1);
  assert.doesNotMatch(advice(f, prompt), /change approach/i);
});

test('a failed read-only correction cannot spend the opportunity to try a genuinely different check', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  for (let i = 0; i < 2; i++) {
    const prompt = f.enter();
    if (i) assert.match(prompt, /REPORT REPAIR ONLY/);
    for (let j = 0; j < 6; j++) {
      const { event, gate } = f.call('read', { path: 'notes.txt' });
      if (gate?.terminate) break;
      f.emit('tool_result', { ...event, content: [{ type: 'text', text: 'Helpful note' }] });
    }
    f.emit('agent_settled');
  }
  assert.equal(f.s.phase, 'active');
  assert.equal(f.s.reportRepair, false);
  assert.equal(f.s.workflow.tasks[0].investigations, 1);
  assert.match(f.enter(), /Change approach/);
  f.tool('read', { path: 'app.txt' }, 'July');
  assert.match((await f.checkpoint('verified')).content[0].text, /submitted/);
  f.emit('agent_settled');
  assert.equal(f.s.workflow.stage, 'audit');
});

test('a fresh measurement remains submittable at the investigation fence; neither interruption nor steering can accept it', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  f.enter();
  const result = batch(f, 0, [['read', { path: 'app.txt' }, 'July']]);
  const id = /Loop receipt (\w+)/.exec(result.toolResults[0].content.at(-1).text)[1];
  for (let n = 1; n <= 15 && f.s.activity.mode !== 'yield'; n++)
    batch(f, n, [['ls', { path: '.' }, 'app.txt']]);
  assert.equal(f.s.activity.mode, 'yield');
  assert.match((await f.checkpoint('verified', { evidence: [id] })).content[0].text, /submitted/);
  f.emit('input', { source: 'rpc', streamingBehavior: 'steer', text: 'Keep the output offline.' });
  f.emit('agent_settled', { aborted: true });
  assert.equal(f.s.phase, 'paused');
  assert.match(f.s.reason, /source was not reported/);
  assert.equal(f.s.goalVersion, 1);
  assert.ok(!f.history().some((e) => e.kind === 'verified' || e.kind === 'route-limit'));
});

test('search churn without usage data redirects twice then releases independent work, never a permission claim', async (t) => {
  const f = run(
    t,
    (s) => s.workflow.tasks.push({ ...s.workflow.tasks[0], id: 'T2', outcome: 'Read independent notes' }),
    true,
  );
  await f.cmd('resume');
  for (let i = 0; i < 2; i++) {
    f.enter();
    let cut = false;
    for (let n = 1; n <= 24; n++) {
      if (
        batch(f, n, [['bash', { command: `wc -l app.txt; echo ${n}` }, `1 app.txt\n${n}`]], null).terminated
      ) {
        cut = true;
        break;
      }
    }
    assert.ok(cut);
    f.emit('agent_settled');
  }
  assert.equal(f.s.phase, 'active');
  assert.match(f.s.workflow.tasks[0].blocker, /Controller stopped repeated investigation/);
  assert.match(f.enter(), /CURRENT TASK T2/);
});

test('timeout and exact-edit failures prompt a fresh check, preserve the target, and cannot become proof', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  const prompt = f.enter();
  batch(f, 1, [
    ['bash', { command: 'timeout 15 node browser.cjs' }, 'EXIT=124\nCommand exited with code 1', true],
  ]);
  assert.match(advice(f, prompt), /timed out.*fresh/i);
  assert.equal(f.s.activity.timeouts, 1);
  assert.ok(f.call('bash', { command: 'timeout 15 node browser.cjs' }).gate.block);
  f.tool(
    'edit',
    { path: 'app.txt', edits: [{ oldText: 'August', newText: 'Sep' }] },
    'Could not find edits[0]. The oldText must match exactly.',
    true,
  );
  assert.ok(f.call('write', { path: 'app.txt', content: 'replace all' }).gate?.block);
  f.tool('read', { path: 'app.txt' }, 'July');
  assert.ok(!f.call('edit', { path: 'app.txt', edits: [{ oldText: 'July', newText: 'July!' }] }).gate);
  f.emit('agent_settled');
  assert.ok(f.s.needsInspection && f.s.pendingEffects.opaque);
  assert.equal(f.s.workflow.tasks[0].state, 'doing');
  assert.match(f.enter(), /READ-ONLY RECOVERY/);
});

test('a masked timeout receives no receipt and survives the investigation cutoff as an unresolved effect', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  f.enter();
  const result = batch(f, 0, [
    ['bash', { command: 'timeout 1 node controls.cjs; echo EXIT=$?' }, 'EXIT=124'],
  ]);
  assert.doesNotMatch(JSON.stringify(result.toolResults), /Loop receipt/);
  assert.equal(f.s.pendingEffects.operations[0].result, 'error');
  for (let i = 1; i < 15 && f.s.activity.mode !== 'yield'; i++)
    batch(f, i, [['ls', { path: '.' }, 'app.txt']]);
  assert.equal(f.s.activity.mode, 'yield');
  f.emit('agent_settled');
  assert.ok(f.s.needsInspection && f.s.pendingEffects.opaque);
  assert.match(f.enter(), /READ-ONLY RECOVERY/);
  assert.ok(f.call('write', { path: 'app.txt', content: 'no' }).gate.block);
});

test('Ada 101: a malformed checkpoint at yield can be corrected without reopening tools or losing evidence', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  const prompt = f.enter();
  const id = receiptId(batch(f, 0, [['read', { path: 'app.txt' }, 'July']]).toolResults[0]);
  for (let i = 1; i < 15 && f.s.activity.mode !== 'yield'; i++)
    batch(f, i, [['ls', { path: '.' }, 'app.txt']]);
  assert.equal(f.s.activity.mode, 'yield');
  f.emit('turn_start');
  f.emit('message_end', {
    message: {
      role: 'assistant',
      stopReason: 'toolUse',
      content: [
        { type: 'toolCall', name: 'loop_checkpoint', id: 'bad', arguments: { sources: [{ note: 'oops' }] } },
      ],
    },
  });
  f.emit('turn_end', { toolResults: [{ toolCallId: 'bad', toolName: 'loop_checkpoint', isError: true }] });
  assert.match(advice(f, prompt), /Correct only.*evidence/i);
  assert.match((await f.checkpoint('verified', { evidence: [id] })).content[0].text, /submitted/);
  assert.equal(f.s.phase, 'active');
  assert.ok(f.call('write', { path: 'app.txt', content: 'no' }).gate.block);
  f.emit('agent_settled');
  assert.equal(f.s.workflow.stage, 'audit');
  assert.equal(f.history().filter((e) => e.kind === 'checkpoint-repair').length, 1);
});

test('costly changing search results cannot subsidize a cycle of refused browser routes', async (t) => {
  const f = run(
    t,
    (s) => {
      s.goal += ' Do not change files outside this workspace.';
    },
    true,
  );
  await f.cmd('resume');
  f.enter();
  for (let i = 0; i < 24 && f.s.activity.mode !== 'yield'; i++) {
    const response =
      i % 2
        ? ['grep', { pattern: 'term' + i }, 'line ' + i]
        : [
            'codemode',
            { code: `return await tools.mcp__chrome__evaluate_script({pageId:2,function:"()=>${i}"});` },
            '',
          ];
    batch(f, i, [response], 62000);
  }
  assert.equal(f.s.activity.mode, 'yield');
  assert.ok(f.s.activity.responses <= 12);
});

test('fresh helper edits cannot indefinitely displace browser acceptance after repeated route refusals', async (t) => {
  const f = run(
    t,
    (s) => {
      s.goal = 'Capture a screenshot. Do not change files outside this workspace.';
      s.workflow.tasks[0].acceptance = 'Capture a screenshot.';
    },
    true,
  );
  await f.cmd('resume');
  f.enter();
  for (let i = 0; i < 2; i++)
    batch(f, i, [['bash', { command: 'node -e "console.log(' + i + ')"' }, 'denied']], 18000);
  for (let i = 2; i < 30 && f.s.activity.mode !== 'yield'; i++) {
    const p = `helper${i}.cjs`;
    f.emit('turn_start');
    const e = { toolName: 'write', toolCallId: 'helper' + i, input: { path: p, content: 'x' } };
    f.emit('message_end', {
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', name: 'write' }],
        usage: { totalTokens: 22000 },
      },
    });
    assert.ok(!f.emit('tool_call', e)?.block);
    f.write(p, 'x');
    f.emit('tool_result', { ...e, content: [{ type: 'text', text: 'saved' }] });
    f.emit('turn_end');
  }
  assert.equal(f.s.activity.mode, 'yield');
  assert.ok(f.s.activity.changes >= 3 && f.s.activity.responses < 16);
});

test('invalid calls rejected before the tool hook cannot defeat the final fence', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  f.enter();
  for (let i = 0; i < 20 && f.s.phase === 'active'; i++) {
    f.emit('turn_start');
    f.emit('message_end', {
      message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', name: 'unknown' }] },
    });
    f.emit('turn_end');
  }
  assert.equal(f.s.phase, 'paused');
  assert.match(f.s.reason, /Controller could not close/);
  assert.equal(f.s.activity.responses, 10);
  assert.ok(!f.history().some((e) => e.kind === 'verified'));
});

test('a mixed batch with a forbidden external cleanup never journals or dispatches the cleanup', async (t) => {
  const f = run(
    t,
    (s) => {
      s.goal += '. Do not publish or change files outside this workspace.';
    },
    true,
  );
  await f.cmd('resume');
  f.enter();
  const { gates, toolResults } = batch(f, 1, [
    ['read', { path: 'app.txt' }, 'July'],
    ['bash', { command: 'rm -f /tmp/old-check.log' }, 'not executed'],
  ]);
  assert.ok(gates[1]?.block);
  assert.ok(!f.history().some((e) => e.kind === 'intent'));
  assert.match(toolResults[0].content.at(-1).text, /Loop receipt/);
  assert.match((await f.checkpoint('verified')).content[0].text, /submitted/);
  f.emit('agent_settled');
  assert.equal(f.s.workflow.stage, 'audit');
});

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

const receiptId = (result) => /Loop receipt (\w+)/.exec(result.content.at(-1).text)[1];

for (const iteration of [66, 85])
  test(`field resume ${iteration}: a misclassified baseline can pass, then a fresh local page can measure UI despite old holds`, async (t) => {
    let url;
    const f = run(
      t,
      (s, cwd) => {
        mkdirSync(path.join(cwd, 'tests'));
        writeFileSync(path.join(cwd, 'tests/sim.test.mjs'), 'simulation');
        url = pathToFileURL(path.join(cwd, 'index.html')).href;
        const old = (tool, input, pageId) => ({
          tool,
          iteration: 40,
          result: 'returned',
          subjects: [],
          resource: pageId ? hash(String(pageId)) : undefined,
          fingerprint: hash(tool + '\0' + JSON.stringify(input)),
        });
        const stale =
          iteration === 66
            ? 'Wait until the browser gate is lifted. Navigate old tab 1.'
            : 'Use evaluate_script and window.SK.runAuto on every seed.';
        Object.assign(s, {
          i: iteration,
          reason: 'Four attempts without verified progress. ' + stale,
          stalls: 4,
          next: stale,
          goal: 'Verify baseline and play in the browser. Do not publish or change files outside this workspace.',
          quarantine: {
            journal: {
              operations: [
                old('mcp__chrome__new_page', { url }),
                old('codemode', { code: 'old wrapper' }),
                old('mcp__chrome__click', { pageId: 2, uid: 'ancienne' }, 2),
              ],
            },
          },
        });
        s.workflow.tasks = validateTasks([
          {
            id: 'T1',
            dependsOn: [],
            outcome: 'Re-verify offline baseline of index.html',
            requirement: 'Simulation, speed, handoff',
            acceptance:
              '`node tests/sim.test.mjs` prints ALL PASS and metrics recorded verbatim for the browser read-back comparison',
          },
          {
            id: 'T2',
            dependsOn: ['T1'],
            outcome: 'Offline browser verification',
            requirement: 'Play in the browser',
            acceptance: 'In a browser click Play then inspect victory with zero console messages.',
          },
        ]);
        Object.assign(s.workflow.tasks[0], {
          lastFinding: stale,
          remaining: stale,
          detours: 2,
          investigations: 1,
        });
      },
      true,
    );
    f.write('index.html', '<title>Run</title>');
    await f.cmd('resume');
    const p = f.enter();
    assert.match(p, /"kind":"run"/);
    assert.doesNotMatch(p, /lifted|old tab 1|"kind":"browser"|evaluate_script|window.SK.runAuto/);
    const call = f.call('bash', { command: 'node tests/sim.test.mjs' });
    if (call.gate?.block) {
      assert.match(call.gate.reason, /workspace/i);
      t.skip('strict execution needs Bubblewrap');
      return;
    }
    assert.match(call.event.input.command, /bwrap/);
    const measurement = f.emit('tool_result', {
      ...call.event,
      content: [{ type: 'text', text: '160 checks; ALL PASS' }],
    });
    assert.match(
      (await f.checkpoint('verified', { evidence: [receiptId(measurement)] })).content[0].text,
      /submitted/,
    );
    f.settle();
    assert.equal(f.s.workflow.tasks[0].proof[0].versions['index.html'], hash('<title>Run</title>'));
    const ui = f.enter();
    assert.match(ui, /CURRENT TASK T2/);
    assert.match(ui, /new_page/);
    if (iteration === 85) {
      f.write('tests/ui.cjs', 'browser launcher');
      f.tool(
        'bash',
        { command: 'node tests/ui.cjs' },
        'Error: spawn /home/operator/.cache/ms-playwright/chromium/chrome-headless-shell ENOENT',
        true,
      );
      assert.match(advice(f, ui), /isolated.*launcher.*new_page/i);
      f.settle();
      const recovered = f.enter();
      assert.match(recovered, /launcher unavailable in isolation/i);
      assert.doesNotMatch(recovered, /\/home\/operator|diagnose failed assertions/i);
      assert.equal(f.s.workflow.active, 'T2');
      assert.equal(f.s.needsInspection, false);
    }
    assert.ok(f.call('mcp__chrome__navigate_page', { pageId: 1, url }).gate.block);
    f.tool(
      'codemode',
      { code: `return await tools.mcp__chrome__new_page({url: ${JSON.stringify(url)}});` },
      `## Pages\n1: about:blank\n2: Run (${url}) [selected]`,
    );
    const wrap = (name, input) => ({
      code: `return await tools.mcp__chrome__${name}(${JSON.stringify(input)});`,
    });
    const blank = f.tool('codemode', wrap('take_snapshot', { pageId: 2 }), 'uid=1_2 button "Play"');
    assert.match(
      (await f.checkpoint('verified', { evidence: [receiptId(blank)] })).content[0].text,
      /interaction/,
    );
    f.tool('codemode', wrap('click', { pageId: 2, uid: '1_2' }), 'Clicked Play');
    const snapshot = f.tool('mcp__chrome__take_snapshot', { pageId: 2 }, 'Victory!');
    const consoleCheck = f.tool(
      'codemode',
      wrap('list_console_messages', { pageId: 2 }),
      'No console messages found.',
    );
    assert.match(
      (await f.checkpoint('verified', { evidence: [receiptId(snapshot), receiptId(consoleCheck)] }))
        .content[0].text,
      /submitted/,
    );
    f.settle();
    assert.equal(f.s.workflow.stage, 'audit');
    assert.equal(f.s.quarantine.journal.operations.length, 3);
    assert.equal(f.history().filter((e) => e.kind === 'verified').length, 2);
    f.write('index.html', 'different runtime');
    assert.match(f.enter(), /CURRENT TASK T1/);
  });

for (const banked of [false, true, 'restart', 'drift'])
  test(`Ada 101: current scoped captures, read images and bounded canvas pixels, then fresh visual audit (handoff=${banked})`, async (t) => {
    let url, dir;
    const f = run(
      t,
      (s, cwd) => {
        s.goal = 'Visual acceptance. Do not change files outside this workspace.';
        Object.assign(s.workflow.tasks[0], {
          outcome: 'Play-size visual acceptance screenshots',
          requirement: 'Offline visual acceptance',
          acceptance:
            'New shots/ images (it7-*) reviewed at 1:1 covering build screen, busy wave, Siege Walker before AND after planting with legible boss bar, and Feedback Moth; every field-guide row’s preview canvas pixel-checked as drawn (all ~19 rows); any defect found is fixed and re-shot',
          offline: true,
        });
        url = pathToFileURL(path.join(cwd, 'index.html')).href;
        dir = path.join(cwd, 'shots');
        mkdirSync(dir);
      },
      true,
    );
    f.write('index.html', 'original UI');
    await f.cmd('resume');
    const prompt = f.enter();
    assert.match(prompt, /take_screenshot/);
    assert.ok(prompt.includes(JSON.stringify(canvasProbe)));
    assert.match(prompt, /"minimum":5/);
    assert.ok(!f.call('tool_search', { query: 'chrome' }).gate?.block);
    const probe = { pageId: 4, function: canvasProbe };
    const op = 'mcp__chrome__evaluate_script';
    assert.ok(f.call(op, probe).gate.block);
    f.tool('mcp__chrome__new_page', { url }, `4: UI (${url}) [selected]`);
    for (const params of [
      { ...probe, function: canvasProbe + ';fetch(1)' },
      { ...probe, args: [] },
      { ...probe, sourcePath: 'custom.js' },
    ])
      assert.ok(f.call(op, params).gate.block);
    const image = (p) => {
      const { gate, event } = f.call('read', { path: p });
      assert.ok(!gate?.block);
      const result = f.emit('tool_result', {
        ...event,
        isError: false,
        content: [{ type: 'image', data: 'YWJj'.repeat(70000), mimeType: 'image/png' }],
      });
      const messages = [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', name: 'read', id: event.toolCallId, arguments: event.input }],
        },
        { role: 'toolResult', toolName: 'read', toolCallId: event.toolCallId, content: result.content },
      ];
      const projected = f.emit('context', { messages })?.messages || messages;
      assert.ok(
        projected.some((m) =>
          m.content?.some?.((part) => part.type === 'image' && part.data.length === 280000),
        ),
      );
      return receiptId(result);
    };
    const ids = [];
    for (let i = 0; i < 5; i++) {
      const file = `it7-test${i}.png`;
      const { gate, event } = f.call('mcp__chrome__take_screenshot', {
        pageId: 4,
        filePath: path.join(dir, file),
      });
      assert.ok(!gate?.block, gate?.reason);
      const actual = i === 1 ? file.replace('.png', '.webp') : file;
      f.write('shots/' + actual, 'image ' + i);
      f.emit('tool_result', {
        ...event,
        content: [
          { type: 'text', text: `Took a screenshot.\nSaved screenshot to ${path.join(dir, actual)}.` },
        ],
      });
      ids.push(image('shots/' + actual));
    }
    const rows = Array.from({ length: 19 }, (_, i) => ['preview-' + i, 118, 72, true]);
    const result = receiptId(
      f.tool(
        op,
        probe,
        'Script ran on page and returned:\n```json\n' + JSON.stringify({ canvasPixels: rows }) + '\n```',
      ),
    );
    if (banked) {
      assert.match(
        (
          await f.checkpoint('working', {
            summary: 'Viewed frames',
            next: 'Compare previews',
            evidence: [result],
          })
        ).content[0].text,
        /submitted/,
      );
      f.settle();
      assert.equal(f.s.workflow.tasks[0].captures.filter((c) => c.review).length, 5);
      if (banked === 'restart') {
        await f.cmd('pause');
        f.emit('session_shutdown');
        f.launch();
        await f.cmd('resume');
      }
      assert.match(f.enter(), /ONE loop_pixels result/);
      if (banked === 'restart') {
        assert.match((await f.checkpoint('verified')).content[0].text, /No current passing measurement/);
        f.tool('mcp__chrome__new_page', { url }, `4: UI (${url}) [selected]`);
        f.tool(op, probe, JSON.stringify({ canvasPixels: rows }));
      }
      if (banked === 'drift') {
        f.write('shots/it7-test0.png', 'different');
        f.tool(op, probe, JSON.stringify({ canvasPixels: rows }));
        assert.match((await f.checkpoint('verified')).content[0].text, /missing current views/);
        f.tool('mcp__chrome__press_key', { pageId: 4, key: 'g' }, 'Pressed g');
        assert.match((await f.checkpoint('verified')).content[0].text, /No current passing measurement/);
        f.settle();
        assert.ok(!f.s.reportRepair);
        assert.equal(f.s.stalls, 0);
        assert.match(f.enter(), /ONE loop_pixels result/);
        return;
      }
      assert.match(
        (await f.checkpoint('verified', { evidence: ['made-up'] })).content[0].text,
        /Missing or stale/,
      );
      assert.match(
        (await f.checkpoint('complete', { summary: 'All views inspected, previews drawn' })).content[0].text,
        /task verification only/,
      );
    } else {
      assert.match(
        (await f.checkpoint('verified', { evidence: [ids[0], result] })).content[0].text,
        /distinct current images/,
      );
      assert.match((await f.checkpoint('verified', { evidence: ids })).content[0].text, /pixels/);
      assert.match(
        (await f.checkpoint('verified', { evidence: [...ids, result] })).content[0].text,
        /submitted/,
      );
    }
    f.settle();
    assert.equal(f.s.workflow.stage, 'audit');
    assert.equal(f.s.workflow.tasks[0].proof.find((p) => p.kind === 'pixels').rows, 19);
    assert.match(f.enter(), /review all cited screenshot/);
    const file = receiptId(f.tool('read', { path: 'index.html' }, 'original UI'));
    assert.match(
      (await f.checkpoint('complete', { evidence: [file] })).content[0].text,
      /current screenshot/,
    );
    const current = ids.map((_, i) => image(`shots/it7-test${i}.${i === 1 ? 'webp' : 'png'}`));
    assert.match(
      (await f.checkpoint('complete', { evidence: [file, ...current] })).content[0].text,
      /submitted/,
    );
    f.settle();
    assert.equal(f.s.phase, 'complete');
  });

test('UI pressure crosses handoffs but a new measured interaction earns a fresh route', () => {
  const task = { id: 'T1' },
    s = { workflow: { tasks: [task] } },
    grant = { file: 'index.html', version: 'v1' };
  function dispatch(i, body) {
    const turn = {
      task: 'T1',
      version: 0,
      watch: { ui: true, stats: { pressure: 0, responses: 6 }, batch: { tokens: 40000 } },
    };
    observeUI(
      s,
      task,
      turn,
      {
        kind: 'browser',
        interacted: true,
        uiStep: { action: 'click', view: body },
        body: `uid=${i}_94 button "${body}"`,
      },
      { op: 'take_snapshot' },
      grant,
    );
    chargeRoute(s, turn);
    return turn.watch.stats.pressure;
  }
  assert.equal(dispatch(0, 'Play'), 0);
  for (let i = 1; i <= 4; i++) dispatch(i, 'Play');
  assert.equal(dispatch(5, 'Play'), 9);
  assert.equal(dispatch(6, 'Upgrade'), 0);
  assert.equal(task.uiHistory.debt, 0);
  assert.equal(dispatch(7, 'Upgrade'), 0);
  assert.equal(task.uiHistory.debt, 2);
});

function uiRun(t, configure) {
  let url;
  const f = run(
    t,
    (s, cwd) => {
      s.goal = 'Verify controls. Do not change files outside this workspace.';
      Object.assign(s.workflow.tasks[0], {
        outcome: 'Browser controls',
        requirement: 'Exercise UI',
        acceptance: 'Click a button in a browser. Check the resulting state.',
      });
      url = pathToFileURL(path.join(cwd, 'index.html')).href;
      configure?.(s, cwd);
    },
    true,
  );
  f.write('index.html', 'UI');
  return Object.assign(f, {
    page(pageId, uid, label = 'Build pad 1') {
      f.tool('mcp__chrome__new_page', { url }, `${pageId}: UI (${url}) [selected]`);
      return receiptId(f.tool('mcp__chrome__take_snapshot', { pageId }, `uid=${uid} button "${label}"`));
    },
  });
}

test('Ada 170: keyboard and menu interaction cannot close a canvas pointer obligation', async (t) => {
  const f = uiRun(t, (s) => {
    s.workflow.tasks[0].acceptance = 'In the browser use keyboard+canvas pointer.';
  });
  await f.cmd('resume');
  f.enter();
  f.page(7, '1_1', 'Play');
  const act = (op, args, uid, label) => {
    f.tool('mcp__chrome__' + op, { pageId: 7, ...args }, 'OK');
    return receiptId(f.tool('mcp__chrome__take_snapshot', { pageId: 7 }, `uid=${uid} button "${label}"`));
  };
  act('click', { uid: '1_1' }, '2_1', 'Select');
  const id = act('press_key', { key: '1' }, '3_1', 'Build pad 2');
  assert.match((await f.checkpoint('verified', { evidence: [id] })).content[0].text, /keyboard and pointer/);
  const built = act('click', { uid: '3_1' }, '4_1', 'Tower built');
  assert.match((await f.checkpoint('verified', { evidence: [built] })).content[0].text, /submitted/);
  f.settle();
  assert.deepEqual(f.s.workflow.tasks[0].proof[0].modes, ['pointer', 'keyboard', 'surface']);
});

test('Ada 144/148: a reused page number is not the identity of a failed click', async (t) => {
  const name = 'mcp__chrome__click';
  const f = uiRun(t, (s, cwd) => {
    const op = (pageId, uid, result) => ({
      tool: name,
      result,
      ...operationGuard({ toolName: name, input: { pageId, uid } }, cwd),
    });
    s.quarantine = {
      journal: { operations: [op(4, 'old', 'error'), op(5, 'old', 'error'), op(6, 'old', 'pending')] },
    };
    s.doNotReplay = [op(7, '7_89').fingerprint];
  });
  await f.cmd('resume');
  f.enter();
  for (const pageId of [4, 5, 6]) f.page(pageId, `${pageId}_89`, 'Play');
  assert.match(f.call('mcp__chrome__new_page', { url: 'file:///fourth.html' }).gate.reason, /tab limit/);
  assert.ok(f.call(name, { pageId: 4, uid: 'old' }).gate?.block);
  assert.ok(f.call(name, { pageId: 6, uid: '6_89' }).gate?.block);
  f.tool('read', { path: 'index.html' }, 'UI');
  const input = { pageId: 4, uid: '4_89' };
  const { event, gate } = f.call('codemode', {
    code: `return await tools.${name}(${JSON.stringify(input)});`,
  });
  assert.ok(!gate?.block, gate?.reason);
  const child = { toolCallId: 'play', parentToolCallId: event.toolCallId, toolName: name, input };
  assert.ok(!f.emit('tool_call', child)?.block);
  const ops = f.s.pendingEffects.operations.slice(-2);
  assert.ok(ops[0].session);
  assert.equal(ops[1].session, ops[0].session);
  f.emit('tool_result', { ...child, content: [{ type: 'text', text: 'Clicked' }] });
  f.emit('tool_result', { ...event, content: [{ type: 'text', text: 'Script completed' }] });
  f.tool(name, { pageId: 5, uid: '5_89' }, 'Clicked');
  assert.notEqual(f.s.pendingEffects.operations.at(-1).session, ops[0].session);
  assert.equal(f.s.quarantine.journal.operations.length, 3);
});

test('an explicit no-replay fingerprint on a fresh tab remains binding below the tab cap', async (t) => {
  const name = 'mcp__chrome__click';
  const other = uiRun(t, (s, cwd) => {
    s.doNotReplay = [operationGuard({ toolName: name, input: { pageId: 7, uid: '7_89' } }, cwd).fingerprint];
  });
  await other.cmd('resume');
  other.enter();
  other.page(7, '7_89', 'Play');
  assert.ok(other.call(name, { pageId: 7, uid: '7_89' }).gate?.block);
});

test('Ada 154: a measured Play transition at three stalls resets stagnation, not verification', async (t) => {
  const f = uiRun(t, (s) => {
    s.coverage = { 'T1:baseline': true };
  });
  await f.cmd('resume');
  for (let i = 0; i < 3; i++) {
    f.enter();
    const id = f.page(7, `${i}_90`, 'Watch');
    await f.checkpoint('working', {
      summary: 'Still on title ' + i,
      next: 'Observe running mode',
      evidence: [id],
    });
    f.settle();
    assert.equal(f.s.stalls, i + 1);
  }
  assert.match(f.enter(), /Tabs opened by this run/);
  f.tool('mcp__chrome__take_snapshot', { pageId: 7 }, 'uid=9_90 button "Watch"');
  f.tool('mcp__chrome__click', { pageId: 7, uid: '9_90' }, 'Clicked');
  const result = receiptId(
    f.tool('mcp__chrome__take_snapshot', { pageId: 7 }, 'uid=10_90 button "Pause" Wave 1 6s'),
  );
  await f.checkpoint('working', {
    summary: 'Observed running Auto',
    next: 'Check later wave',
    evidence: [result],
  });
  f.settle();
  assert.equal(f.s.phase, 'active');
  assert.equal(f.s.stalls, 0);
  assert.equal(f.s.workflow.tasks[0].state, 'doing');
  assert.equal(f.s.workflow.tasks[0].browserProgress.steps[0].id, result);
  for (const [uid, before, after] of [
    ['11_90', 'Watch', 'Pause'],
    ['12_90', 'Pause', 'Pause'],
  ]) {
    f.enter();
    f.tool('mcp__chrome__take_snapshot', { pageId: 7 }, `uid=${uid} button "${before}" Wave 1 7s`);
    f.tool('mcp__chrome__click', { pageId: 7, uid }, 'Clicked');
    const id = receiptId(
      f.tool('mcp__chrome__take_snapshot', { pageId: 7 }, `uid=13_90 button "${after}" Wave 2 13s`),
    );
    await f.checkpoint('working', {
      summary: 'Checked same controls',
      next: 'Inspect actual result',
      evidence: [id],
    });
    f.settle();
  }
  assert.equal(f.s.stalls, 2);
});

test('visual progress is bounded by requested distinct views, presentation and measurement, not names or tab IDs', () => {
  const t = {},
    checks = [
      { kind: 'screenshot', minimum: 2, prefix: 'shots/it-' },
      { kind: 'pixels', minimum: 2 },
    ];
  const frame = (subject, stamp) => ({
    subject,
    digest: subject,
    image: true,
    capture: true,
    presented: true,
    versions: { [subject]: stamp },
  });
  const advance = (r) => evidence.browserProgress(t, checks, [r], 0);
  assert.ok(!advance(frame('outside.png', 'a')));
  assert.ok(!advance({ ...frame('shots/it-a.png', 'a'), presented: false }));
  assert.ok(advance(frame('shots/it-a.png', 'a')));
  assert.ok(!advance(frame('shots/it-copy.png', 'a')));
  assert.ok(advance(frame('shots/it-b.png', 'b')));
  assert.ok(!advance(frame('shots/it-c.png', 'c')));
  assert.ok(!advance({ kind: 'pixels', page: 5, rows: 1 }));
  assert.ok(advance({ kind: 'pixels', page: 5, rows: 2 }));
  assert.ok(!advance({ kind: 'pixels', page: 6, rows: 3 }));
  assert.equal(t.browserProgress.steps.length, 3);
});

test('Ada 141: salvage only a superseded before snapshot for working, never for verification or a fabricated ID', async (t) => {
  const f = uiRun(t);
  await f.cmd('resume');
  f.enter();
  const old = f.page(22, '42_5');
  f.tool('mcp__chrome__click', { pageId: 22, uid: '42_5' }, 'Clicked');
  const after = receiptId(f.tool('mcp__chrome__take_snapshot', { pageId: 22 }, 'uid=43_1 button "Upgrade"'));
  const file = receiptId(f.tool('read', { path: 'index.html' }, 'UI'));
  const args = { summary: 'Opened game', next: 'Inspect rendered state', evidence: [after, file, old] };
  assert.match((await f.checkpoint('verified', args)).content[0].text, /stale/);
  assert.match(
    (await f.checkpoint('working', { ...args, evidence: [after, 'invented'] })).content[0].text,
    /stale/,
  );
  assert.match((await f.checkpoint('working', args)).content[0].text, /snapshot omitted/);
  f.settle();
  assert.equal(f.s.phase, 'active');
  assert.deepEqual(f.history().find((e) => e.kind === 'report').data.proof, [after, file]);
  assert.equal(f.s.workflow.tasks[0].state, 'doing');
});

test('before image cannot be silently discarded without a cited current result on that same page', async (t) => {
  const f = uiRun(t);
  await f.cmd('resume');
  f.enter();
  const old = f.page(1, '1_1');
  f.tool('mcp__chrome__click', { pageId: 1, uid: '1_1' }, 'Clicked');
  f.page(2, '2_1');
  f.tool('mcp__chrome__click', { pageId: 2, uid: '2_1' }, 'Clicked');
  const other = receiptId(f.tool('mcp__chrome__take_snapshot', { pageId: 2 }, 'Other state'));
  assert.match(
    (await f.checkpoint('working', { next: 'Inspect result', evidence: [old, other] })).content[0].text,
    /stale/,
  );
});

test('Ada T3: control timeouts survive recovery and page/UID changes, but another control and changed HTML remain usable', async (t) => {
  const f = uiRun(t);
  await f.cmd('resume');
  for (const pageId of [8, 11]) {
    f.enter();
    const uid = pageId + '_94';
    f.page(pageId, uid);
    f.tool(
      'mcp__chrome__click',
      { pageId, uid },
      `Error: Failed to interact with the element with uid ${uid}. Timeout`,
      true,
    );
    f.emit('agent_settled');
    assert.ok(f.s.needsInspection);
    assert.match(f.enter(), /RECOVERY/);
    f.settle('Failed to interact. Do not replay.');
  }
  assert.equal(f.history().filter((e) => e.kind === 'control-failed').length, 2);
  await f.cmd('pause');
  await f.cmd('resume');
  f.enter();
  f.page(14, '45_94');
  const intents = f.history().filter((e) => e.kind === 'intent').length;
  assert.match(
    f.call('codemode', { code: 'return await tools.mcp__chrome__click({pageId:14,uid:"45_94"});' }).gate
      .reason,
    /different visible/,
  );
  assert.equal(f.history().filter((e) => e.kind === 'intent').length, intents);
  f.page(15, '46_95', 'Build pad 2');
  f.tool('mcp__chrome__click', { pageId: 15, uid: '46_95' }, 'Clicked another');
  f.write('index.html', 'Updated');
  f.page(16, '47_94');
  f.tool('mcp__chrome__click', { pageId: 16, uid: '47_94' }, 'Clicked');
  assert.ok(f.s.quarantine);
  assert.equal(f.s.workflow.tasks[0].state, 'doing');
});

test('a completed code-mode wrapper does not turn its failed child into interaction evidence', async (t) => {
  const f = uiRun(t);
  await f.cmd('resume');
  f.enter();
  f.page(8, '33_94');
  const { event, gate } = f.call('codemode', {
    code: 'return await tools.mcp__chrome__click({pageId:8,uid:"33_94"});',
  });
  assert.ok(!gate?.block, gate?.reason);
  const child = {
    toolName: 'mcp__chrome__click',
    input: { uid: '33_94', pageId: 8 },
    parentToolCallId: event.toolCallId,
    toolCallId: 'child',
  };
  const blocked = f.emit('tool_call', child);
  assert.ok(!blocked?.block, blocked?.reason);
  const text = 'Error: Failed to interact with the element with uid 33_94.';
  f.emit('tool_result', { ...child, isError: true, content: [{ type: 'text', text }] });
  f.emit('tool_result', {
    ...event,
    isError: false,
    content: [
      {
        type: 'text',
        text:
          'Script completed\nWall time 5.3 seconds\nOutput:\n' +
          JSON.stringify({ content: [{ type: 'text', text }] }),
      },
    ],
  });
  assert.equal(f.history().filter((e) => e.kind === 'control-failed').length, 1);
  const id = receiptId(f.tool('mcp__chrome__take_snapshot', { pageId: 8 }, 'uid=34_94 button "Build pad 1"'));
  const report = await f.checkpoint('verified', { evidence: [id] });
  assert.match(report.content[0].text, /Not accepted/);
});

test('an expensive UI detour cannot reset its cost by alternating unrelated searches and fresh text', async (t) => {
  const f = uiRun(t);
  await f.cmd('resume');
  f.enter();
  batch(f, 0, [['bash', { command: 'node -e "console.log(42)"' }, 'blocked']], 40000);
  for (let i = 1; i < 22 && f.s.activity.mode !== 'yield'; i++) {
    if (i % 2) batch(f, i, [['read', { path: 'notes.txt' }, 'fresh ' + i]], 40000);
    else batch(f, i, [['grep', { pattern: 'fresh' + i }, 'fresh ' + i]], 40000);
  }
  assert.equal(f.s.activity.mode, 'yield');
  assert.ok(f.s.activity.tokens <= 400000);
});

test('visual checks do not accept an empty array, an undrawn row, log snippets or a negated request', () => {
  for (const text of [
    '{}',
    '{"canvasPixels":[]}',
    '{"canvasPixels":[["A",8,8,true],["B",8,8,false]]}',
    'log {"canvasPixels":[["A",8,8,true]]}',
  ])
    assert.equal(pixelRows(text), 0);
  assert.deepEqual(visualChecks({ acceptance: 'Do not capture screenshots. No canvas pixel-checks.' }), []);
});

test('a changed local file cannot certify a stale tab, and takeover cancels the tab grant', async (t) => {
  let url;
  const f = run(
    t,
    (s, cwd) => {
      s.goal = 'Test a browser. Do not change files outside this workspace.';
      url = pathToFileURL(path.join(cwd, 'index.html')).href;
    },
    true,
  );
  f.write('index.html', 'first');
  await f.cmd('resume');
  f.enter();
  const tab = () => f.tool('mcp__chrome__new_page', { url }, `## Pages\n3: Test (${url}) [selected]`);
  tab();
  f.tool('mcp__chrome__take_snapshot', { pageId: 3 }, 'First version');
  f.write('index.html', 'second');
  assert.ok(f.call('mcp__chrome__take_snapshot', { pageId: 3 }).gate.block);
  tab();
  f.tool('mcp__chrome__take_snapshot', { pageId: 3 }, 'Second version');
  f.settle();
  await f.cmd('pause');
  await f.cmd('resume');
  f.enter();
  assert.ok(f.call('mcp__chrome__click', { pageId: 3, uid: '1_2' }).gate.block);
});

for (const iteration of [614, 657])
  test(`field resume ${iteration}: a failed lookup and a passed bank test need only a current tracker passage, not another recovery`, async (t) => {
    const f = run(
      t,
      (s, cwd) => {
        const goal = 'Follow SPEC.md. Keep COVERAGE.md current. Do not deploy.';
        const put = (p, body) => writeFileSync(path.join(cwd, p), body);
        put('SPEC.md', 'Run a bank trip.');
        put('COVERAGE.md', 'Checked Frog bank recovery.\n' + 'other data\n'.repeat(6000));
        mkdirSync(path.join(cwd, 'tests'));
        mkdirSync(path.join(cwd, '.cache'));
        put('tests/trip.cjs', 'Trip test');
        put('.cache/data.js', 'Pinned world');
        Object.assign(s, {
          i: iteration,
          goal,
          next: 'Read 441 lines, over and over.',
          reason: 'Four attempts without verified progress. Repeated tool failures on T13.',
          recoveryFailures: 4,
          lastFailedTask: 'T13',
          stalls: 3,
        });
        s.workflow.sources = sourcesFor(goal, cwd);
        s.workflow.tasks = validateTasks([
          {
            id: 'T13',
            dependsOn: [],
            outcome: 'Recover the Frog trip after reload',
            requirement: 'Safe recovery',
            acceptance:
              'Run the shipped player offline with mocked APIs. One bank deposit and a safe return to camp. Update COVERAGE.md and the operator guide.',
          },
          {
            id: 'T14',
            dependsOn: ['T13'],
            outcome: 'Next fixture',
            requirement: 'Integration',
            acceptance: 'Inspect app.txt',
          },
        ]);
        Object.assign(s.workflow.tasks[0], {
          remaining: s.next,
          previous: {
            summary: 'Received a reply',
            proof: [
              {
                kind: 'execution',
                runs: ['tests/trip.cjs'],
                arguments: ['.cache/data.js'],
                versions: { 'tests/trip.cjs': hash('Trip test'), '.cache/data.js': hash('Pinned world') },
              },
            ],
          },
        });
        if (iteration === 657) {
          const amendments = [
            'Start the basic leveling script for my character. First check whether it is already running so there is no duplicate. Keep development tests offline. Do not deploy or expand permissions.',
            'Are you going to start a script or is my character going to sit idle?',
          ];
          const blocker =
            'Controller stopped repeated unchanged reads without progress on T13. No new authorization requested.';
          const originalGoal = goal + ' Do not start live gameplay during development.';
          const priorGoalNotes = [
            'Use both cached inputs; do not start live gameplay.',
            'Start a script now',
          ];
          Object.assign(s, {
            goalVersion: 2,
            goalAmendments: amendments,
            originalGoal,
            goal: [originalGoal, ...priorGoalNotes, ...amendments].join('\n'),
            priorGoalNotes,
            clarifications: [...priorGoalNotes, ...amendments],
            decisions: [
              {
                task: 'T24',
                iteration: 657,
                revision: 2,
                kind: 'inference',
                description: 'Earlier restriction supersedes the leveling exception.',
              },
            ],
            reason: 'No runnable tasks: T13 (0 downstream tasks waiting): ' + blocker,
          });
          const trip = s.workflow.tasks[0];
          Object.assign(trip, {
            state: 'blocked',
            reassessed: true,
            blocker,
            dependsOn: ['T12'],
            remaining: 'Re-read 121–351 and 358–441 verbatim.',
          });
          const old = receipt(
            'mcp__fixture__browser_code_status',
            { content: [{ type: 'text', text: 'CODE running.' }] },
            {},
            cwd,
            { observed: true },
          );
          const read = receipt(
            'read',
            { content: [{ type: 'text', text: 'July' }] },
            { path: 'app.txt' },
            cwd,
          );
          s.workflow.tasks = Array.from({ length: 27 }, (_, i) => {
            const id = 'T' + (i + 1),
              rev = id === 'T24' ? 1 : id === 'T27' ? 2 : null;
            if (id === 'T13') return trip;
            const r = rev ? old : read;
            return {
              id,
              operatorRevision: rev,
              state: 'verified',
              outcome: rev ? amendments[rev - 1] : 'Inspect app.txt',
              dependsOn: [],
              requirement: 'Apply current instructions',
              acceptance: rev
                ? 'Verify the requested change with actual evidence; a promise is not completion.'
                : 'Inspect app.txt',
              proof: [proofOf(r, 'Earlier observation', id)],
              verifiedCriteria: [{ kind: rev ? 'outcome' : 'file', receipts: [r.digest] }],
            };
          });
          s.quarantine = {
            journal: {
              operations: [{ tool: 'bash', result: 'pending', fingerprint: hash('unresolved') }],
              paths: [],
              opaque: true,
            },
          };
        }
      },
      true,
    );
    await f.cmd('resume');
    const prompt = f.enter();
    assert.match(prompt, /tests\/trip.cjs.*\.cache\/data.js/);
    assert.doesNotMatch(prompt, /441 lines|121–351|358–441|start a script now|supersedes|basic leveling/i);
    if (iteration === 657) {
      assert.equal(f.s.workflow.tasks.filter((t) => t.state === 'verified').length, 24);
      assert.equal(f.s.workflow.active, 'T13');
      assert.equal(f.s.quarantine.journal.operations[0].fingerprint, hash('unresolved'));
      assert.equal(f.s.workflow.history.at(-1).tasks[0].id, 'T27');
    }
    assert.equal(
      f.tool('bash', { command: 'ls .cache/*data* .cache/*common*' }, 'no such file', true),
      undefined,
    );
    f.tool('bash', { command: "sha256sum .cache/data.js; find . -name 'data.js'" }, 'data checksum');
    const pass = f.tool(
      'bash',
      { command: 'node tests/trip.cjs .cache/data.js' },
      'Frog bank: 1 unresolved deposit, 31 checked return legs, 2 camp-only attacks',
    );
    const id = receiptId(pass);
    const failed = await f.checkpoint('verified', { evidence: [id] });
    assert.match(failed.content[0].text, /passage/);
    const record = f.tool(
      'read',
      { path: 'COVERAGE.md', offset: 1, limit: 1 },
      'Checked Frog bank recovery.',
    );
    assert.match(
      (await f.checkpoint('verified', { evidence: [id, receiptId(record)] })).content[0].text,
      /submitted/,
    );
    f.settle();
    assert.equal(f.s.stalls, 0);
    assert.equal(f.s.needsInspection, false);
    assert.equal(f.s.workflow.tasks.find((t) => t.id === 'T13').state, 'verified');
    assert.equal(f.history().filter((x) => x.kind === 'inspection-error').length, 1);
    assert.equal(f.history().filter((x) => x.kind === 'intent' && x.data.tool === 'bash').length, 3);
    if (iteration === 614) assert.match(f.enter(), /CURRENT TASK T14/);
    else {
      const next = f.enter();
      assert.match(next, /CURRENT TASK T24/);
      assert.match(next, /"kind":"running"/);
      assert.doesNotMatch(next, /supersedes|sit idle|121–351/);
      assert.ok(
        next.lastIndexOf('Start the basic leveling script') > next.lastIndexOf('do not start live gameplay'),
      );
      assert.equal(f.s.workflow.tasks.filter((t) => t.state === 'verified').length, 25);
      assert.equal(f.history().filter((e) => e.kind === 'verified').length, 1);
    }
  });

test('a bounded lookup after a successful test preserves that measurement, not one from a changed file or mixed batch', async (t) => {
  const f = run(t, null, true);
  f.write('probe.cjs', 'original');
  await f.cmd('resume');
  f.enter();
  const id = receiptId(f.tool('bash', { command: 'node probe.cjs' }, 'PASS July'));
  f.tool('bash', { command: 'ls .cache/*data*' }, 'no such file', true);
  const submit = () => f.checkpoint('working', { next: 'Verify the named calendar output', evidence: [id] });
  assert.match((await submit()).content[0].text, /submitted/);
  f.settle();
  assert.equal(f.s.phase, 'active');
  assert.ok(!f.s.pendingEffects);
  f.enter();
  f.tool('bash', { command: 'node probe.cjs' }, 'PASS July');
  f.write('probe.cjs', 'changed');
  f.tool('bash', { command: 'ls .cache/*data*' }, 'no such file', true);
  assert.match((await submit()).content[0].text, /stale/);
  f.write('probe.cjs', 'original');
  f.tool('bash', { command: 'node probe.cjs' }, 'PASS July');
  batch(f, 7, [
    ['bash', { command: 'ls .cache/*data*' }, 'no such file', true],
    ['read', { path: 'app.txt' }, 'July'],
  ]);
  assert.match((await submit()).content[0].text, /stale/);
});

test('a rewritten tool call cannot inherit the lookup classification', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  f.enter();
  for (const [command, rewritten] of [
    ['ls .cache/*data*', 'node edit.cjs'],
    ['ls x node edit.cjs', 'ls x\nnode edit.cjs'],
  ]) {
    const { event } = f.call('bash', { command });
    f.emit('tool_result', {
      ...event,
      input: { command: rewritten },
      isError: true,
      content: [{ type: 'text', text: 'partial' }],
    });
  }
  f.settle();
  assert.equal(f.s.needsInspection, true);
  assert.equal(f.s.pendingEffects.operations.length, 2);
  assert.ok(f.s.pendingEffects.operations.every((op) => !op.inspection));
});

test('a fourth unclassified failure guards the action and defers to independent work, not its dependents', async (t) => {
  const f = run(
    t,
    (s) => {
      s.workflow.tasks.push(
        { ...s.workflow.tasks[0], id: 'T2', dependsOn: ['T1'] },
        { ...s.workflow.tasks[0], id: 'T3', outcome: 'Read independent notes' },
      );
    },
    true,
  );
  await f.cmd('resume');
  for (let n = 1; n <= 4; n++) {
    assert.match(f.enter(), /CURRENT TASK T1/);
    f.tool('bash', { command: `node effect${n}.cjs` }, 'partial', true);
    f.settle();
    assert.match(f.enter(), /READ-ONLY RECOVERY/);
    f.settle('Effects unknown.');
  }
  assert.equal(f.s.phase, 'active');
  assert.equal(f.s.workflow.tasks[0].state, 'blocked');
  assert.match(f.enter(), /CURRENT TASK T3/);
  assert.ok(f.call('bash', { command: 'node effect4.cjs' }).gate.block);
  assert.ok(f.s.quarantine.previous.previous.previous);
});

test('overlapping work and repeated checks remain visible across working checkpoints, without transferring proof', async (t) => {
  const f = run(t, null, true);
  f.write('reference.md', lines.join('\n'));
  f.write('case.cjs', 'case');
  await f.cmd('resume');
  f.enter();
  batch(f, 1, [range(1, 60)]);
  batch(f, 2, [['bash', { command: 'node case.cjs' }, 'PASS case']]);
  const r = f.tool('read', { path: 'notes.txt' }, 'Helpful note');
  await f.checkpoint('working', { evidence: [receiptId(r)], next: 'Finish the report.' });
  f.settle();
  const next = f.enter();
  assert.doesNotMatch(next, /isolated test passed/);
  batch(f, 3, [range(3, 60)]);
  assert.ok(f.s.activity.overlap > 90);
  batch(f, 4, [['bash', { command: 'node ./case.cjs' }, 'PASS case']]);
  assert.equal(f.s.activity.checks, 0);
  assert.match(advice(f, next), /repeated check/i);
  f.write('case.cjs', 'new case');
  batch(f, 5, [['bash', { command: 'node case.cjs' }, 'PASS case']]);
  assert.equal(f.s.activity.checks, 1);
});

test('restart remembers a failed lookup, refused route and repeated test only as advice, never as proof or extra permission', async (t) => {
  const f = run(t, null, true);
  f.write('probe.cjs', 'first');
  await f.cmd('resume');
  f.enter();
  const attempt = (n) => {
    const probe = () => batch(f, n, [['bash', { command: 'ls .cache/*missingdata*' }, 'no matches', true]]);
    const deny = () =>
      batch(f, n + 1, [['write', { path: '../untouchable.txt', content: 'private data' }, '']]);
    const check = () => batch(f, n + 2, [['bash', { command: 'node probe.cjs' }, 'PASS July']]);
    return { probe, deny, check };
  };
  const first = attempt(1);
  first.probe();
  assert.ok(first.deny().gates[0].block);
  const id = receiptId(first.check().toolResults[0]);
  await f.checkpoint('working', { evidence: [id], next: 'Inspect actual output' });
  f.settle();
  const saved = f.s.workflow.tasks[0].recentMethods;
  assert.equal(saved?.keys.length, 3);
  assert.doesNotMatch(JSON.stringify(saved), /missingdata|probe|untouchable|private data/);
  f.emit('session_shutdown');
  f.launch();
  await f.cmd('resume');
  const prompt = f.enter();
  assert.match((await f.checkpoint('verified', { evidence: [id] })).content[0].text, /stale/);
  const second = attempt(4);
  second.probe();
  assert.match(advice(f, prompt), /repeated lookup/i);
  assert.ok(second.deny().gates[0].block);
  assert.match(advice(f, prompt), /already refused/i);
  second.check();
  assert.match(advice(f, prompt), /repeated check/i);
  assert.equal(f.s.activity.checks, 0);
  f.write('probe.cjs', 'second');
  attempt(7).check();
  assert.equal(f.s.activity.checks, 1);
  const current = f.tool('read', { path: 'app.txt' }, 'July');
  assert.match(
    (await f.checkpoint('verified', { evidence: [receiptId(current)] })).content[0].text,
    /submitted/,
  );
  f.settle();
  assert.equal(f.s.workflow.stage, 'audit');
});

test('new ranges of a required file advance work across short dispatches; repeating the same range does not', async (t) => {
  const f = run(t, null, true);
  f.write('app.txt', lines.slice(0, 10).join('\n'));
  await f.cmd('resume');
  for (let i = 0; i < 7; i++) {
    const p = f.enter();
    if (i) assert.match(p, new RegExp(`offset=${i + 1} limit=${10 - i}`));
    const r = f.tool('read', { path: 'app.txt', offset: i + 1, limit: 1 }, lines[i]);
    await f.checkpoint('working', { evidence: [receiptId(r)], next: 'Inspect remaining output lines.' });
    f.settle();
    assert.equal(f.s.stalls, 0);
  }
  f.enter();
  const r = f.tool('read', { path: 'app.txt', offset: 7, limit: 1 }, lines[6]);
  await f.checkpoint('working', { evidence: [receiptId(r)], next: 'Inspect remaining output lines.' });
  f.settle();
  assert.equal(f.s.stalls, 1);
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
test('an imposed repair report cannot consume the fourth work stall', async (t) => {
  const f = run(t, null, true);
  await f.cmd('resume');
  for (let i = 0; i <= 3; i++) {
    f.enter();
    const r = f.tool('read', { path: 'app.txt' }, 'July');
    await f.checkpoint('working', { evidence: [receiptId(r)], next: 'Inspect July' });
    f.settle();
    assert.equal(f.s.stalls, i);
  }
  f.enter();
  let stopped = false;
  for (let n = 0; n < 6; n++) {
    const { gate, event } = f.call('read', { path: 'app.txt' });
    if (gate?.terminate) {
      stopped = true;
      break;
    }
    f.emit('tool_result', { ...event, content: [{ type: 'text', text: 'July' }] });
  }
  assert.ok(stopped);
  f.settle();
  assert.match(f.enter(), /REPORT REPAIR ONLY/);
  await f.checkpoint('working', { next: 'Inspect July' });
  f.settle();
  assert.equal(f.s.stalls, 3);
  assert.equal(f.s.phase, 'active');
  assert.ok(!f.s.reportRepair);
  f.enter();
  await f.checkpoint('working', { next: 'Inspect July' });
  f.settle();
  assert.equal(f.s.phase, 'paused');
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
