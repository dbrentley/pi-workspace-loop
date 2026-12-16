import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { trackLocalPage } from './local-checks.mjs';
import { begin, revise, continueRun } from './commands.mjs';
import { receipt, halt } from './core.mjs';
import { settleTurn } from './settlement.mjs';
import { goalPrompt, missingSources, rememberSource, prepareGoal } from './goal.mjs';
import { policy } from './policy.mjs';
import { version } from './evidence.mjs';
import { guidance } from './progress.mjs';
import { projectLoopContext } from './context.mjs';
import { resultsText, goalCard } from './results.mjs';
test('deferral admitted at readiness or independent approval returns to work rather than completing', (t) => {
  const { s, step, read } = fixture(t, 'Create calendar.txt.');
  const submit = (text) => step(text, [read('calendar.txt')]);
  submit('Required formatting deferred to a follow-up.\nREADY');
  assert.equal(s.workflow.stage, 'execute');
  submit('July finalized.\nREADY');
  assert.equal(s.workflow.stage, 'audit');
  submit('The calendar is still provisional.\nVERIFIED');
  assert.equal(s.workflow.stage, 'execute');
  assert.notEqual(s.phase, 'complete');
  submit('July is final.\nREADY');
  submit('Verified July. Optional enhancement deferred to a later release.\nVERIFIED');
  assert.equal(s.phase, 'complete');
});
test('completion handoff keeps implementation, verified files and review separate, even after reload or drift', (t) => {
  const { s, cwd, step, write, read } = fixture(t, 'Create calendar.txt.');
  const asset = 'july #1.svg';
  write(asset, '<svg/>');
  write('screen shot.webp', 'pixels');
  write('pretend.txt', 'not evidence');

  const paths = ['calendar.txt', asset];
  s.workflow.tasks[0].touched = paths;
  const work =
    'Implemented July calendar and a printable graphic.\n' +
    'Further detail. '.repeat(105) +
    '\nOpen calendar.txt. Print preview not tested.';
  const review =
    'Confirmed July independently.\n' + 'Source details. '.repeat(106) + '\nNo printer was connected.';
  step(work + '\nREADY', paths.map(read));
  assert.equal(s.workflow.stage, 'audit', s.next);
  assert.doesNotMatch(goalPrompt(s, {}, cwd), /Implemented July/);
  step(review + '\nVERIFIED', paths.map(read));
  assert.equal(s.phase, 'complete');
  s.goalLoop.assets = [
    {
      path: 'screen shot.webp',
      versions: {
        'screen shot.webp': version('screen shot.webp', cwd),
        'calendar.txt': version('calendar.txt', cwd),
      },
    },
  ];
  const state = JSON.parse(JSON.stringify(s));
  const short = goalCard(state, cwd),
    full = resultsText(state, cwd);
  for (const text of [short, full]) {
    assert.match(text, /Implemented July/);
    assert.match(text, /Confirmed July independently/);
    assert.match(text, /No printer was connected/);
    assert.match(text, /Print preview not tested/);
    assert.match(text, /file:.*july%20%231.svg/);
    assert.match(text, /file:.*screen%20shot.webp/);
    assert.doesNotMatch(text, /pretend.txt/);
  }
  assert.ok(short.length < 2400);
  assert.doesNotMatch(short, /Receipts:/);
  assert.match(full, /Receipts:/);
  assert.ok(full.includes(work) && full.includes(review));
  write('calendar.txt', 'August');
  fs.unlinkSync(path.join(cwd, asset));
  const stale = resultsText(state, cwd);
  assert.match(stale, /Historical completion/);
  assert.doesNotMatch(stale, /file:.*(?:calendar.txt|july%20|screen%20)/);
});
import { tabTool, matchesTab } from './tabs.mjs';
import { cleanupTool, cleanupRequested, rememberScratch } from './scratch.mjs';
import { observeUI } from './ui-routes.mjs';
test('scratch cleanup fails closed on legacy, changed, unowned, linked or unjournaled files', async (t) => {
  const { s, write, cwd } = fixture(t, 'Make an app. Remove your own unnecessary temporary artifacts.');
  assert.ok(cleanupRequested(s));
  assert.ok(!cleanupRequested({ ...s, goal: 'Do not remove your own temporary files.' }));
  const turn = { cleanup: true, version: 0, seen: [] };
  fs.mkdirSync(path.join(cwd, '.build'));
  const p = '.build/run.txt';
  write(p, 'old');
  let save = true;
  const tool = cleanupTool(
    () => ({ s, turn }),
    () => save,
  );
  const run = async (path) =>
    (await tool.execute((turn.cleanupCall = 'clean'), { path }, null, null, { cwd })).content[0].text;
  assert.match(await run(p), /Preserve/);
  rememberScratch(s, p, cwd, version(p, cwd));
  write(p, 'changed');
  assert.match(await run(p), /Preserve/);
  const q = '.build/check.txt';
  write(q, 'ok');
  rememberScratch(s, q, cwd, version(q, cwd));
  fs.linkSync(path.join(cwd, q), path.join(cwd, 'duplicate'));
  assert.match(await run(q), /Preserve/);
  const r = '.build/new.txt';
  write(r, 'new');
  rememberScratch(s, r, cwd, version(r, cwd));
  save = false;
  assert.match(await run(r), /not confirmed/);
  save = true;
  assert.match(await run(r), /Preserve/);
  assert.ok(fs.existsSync(path.join(cwd, r)));
});
test('Ada: distinct measured views survive loss of final receipts without granting proof or infinite retries', (t) => {
  const { s, step } = fixture(t, 'Test an offline browser game.');
  const task = s.workflow.tasks[0];
  for (const label of ['Playing', 'Defeat', 'Restart', 'Restart']) {
    const turn = { watch: { ui: true, batch: {} }, task: 'goal', version: 0, cutout: 'investigation' };
    const page = {
      version: 'file',
      task: 'goal',
      session: 'tab',
      pendingStep: { task: 'goal', before: 'menu', mode: 'pointer', action: 'play' },
    };
    observeUI(
      s,
      task,
      turn,
      { kind: 'browser', interacted: true, body: `uid=1_1 button "${label}"` },
      { op: 'take_snapshot' },
      page,
    );
    step('Changed screen.', [], turn);
    assert.equal(s.phase, 'active');
    assert.equal(s.evidence.length, 0);
  }
  step('Same screen.', [], { cutout: 'investigation' });
  assert.equal(s.phase, 'paused');
});
test('managed controls confirm ownership and return a fresh snapshot; malformed actions never close or replay', async (t) => {
  const { cwd, s, write } = fixture(t);
  write('app.html', '<button>Play</button>');
  const url = pathToFileURL(path.join(cwd, 'app.html')).href,
    ns = 'mcp__chrome__',
    session = 'local';
  const grant = {
    session,
    task: 'goal',
    file: 'app.html',
    namespace: ns,
    version: version('app.html', cwd),
    view: 'menu',
    labels: new Map([['1_2', 'play']]),
  };
  const turn = {
    task: 'goal',
    version: 0,
    tabs: new Map([[3, { url, ns, session, context: 'mine' }]]),
    localPages: new Map([[3, grant]]),
  };
  const tool = tabTool(() => ({ turn, s }));
  let row = `3: ${url} isolatedContext=mine`,
    calls = [];
  const ctx = {
    cwd,
    tools: ['list_pages', 'click', 'take_snapshot', 'close_page'].map((k) => ({ name: ns + k })),
    async executeTool(name) {
      calls.push(name.slice(ns.length));
      return {
        result: {
          content: [
            {
              type: 'text',
              text: name.endsWith('list_pages')
                ? '1: about:blank\n' + row
                : name.endsWith('click')
                  ? 'Clicked'
                  : 'Wave 1',
            },
          ],
        },
      };
    },
  };
  const run = async (args) =>
    (await tool.execute((turn.tabCall = 'id'), args, null, null, ctx)).content[0].text;
  assert.match(await run({ pageId: 3, uid: '1_2' }), /Wave 1/);
  assert.deepEqual(calls, ['list_pages', 'click', 'list_pages', 'take_snapshot']);
  calls = [];
  await run({ pageId: 3, uid: '1_9' });
  await run({ uid: '1_2' });
  await run({ pageId: 3, uid: '1_2', key: 'a' });
  row = row.replace('mine', 'other');
  await run({ pageId: 3, uid: '1_2' });
  assert.ok(calls.every((x) => x === 'list_pages'));
  assert.equal(turn.tabs.size, 1);
});
test('direct creative goals separate subjective taste from demonstrated behavior in work and review', (t) => {
  const { s, step, read } = fixture(t, 'Create a beautiful calendar.txt.');
  s.workflow.tasks[0].touched = ['calendar.txt'];
  const proof = [read('calendar.txt')];
  step('Proved beautiful.\nREADY', proof);
  assert.equal(s.workflow.stage, 'execute');
  step('July checked. Beauty is subjective.\nREADY', proof);
  assert.equal(s.workflow.stage, 'audit');
  step('Beautiful.\nVERIFIED', proof);
  assert.notEqual(s.phase, 'complete');
  step('July confirmed. Beauty is subjective.\nVERIFIED', proof);
  assert.equal(s.phase, 'complete');
});
for (const confirmed of [true, false])
  test(`50 repeated opens stay bounded even when Chrome omits isolation metadata (confirmed=${confirmed})`, async (t) => {
    const { cwd, s, write } = fixture(t);
    write('app.html', '<title>example</title>');
    const url = pathToFileURL(path.join(cwd, 'app.html')).href;
    const turn = { tabs: new Map(), version: 0, localPages: new Map() };
    const tool = tabTool(() => ({ s, turn }));
    let opened = 0;
    let row = '';
    const ctx = {
      cwd,
      tools: ['new_page', 'list_pages', 'close_page'].map((op) => ({ name: 'mcp__chrome__' + op })),
      async executeTool(name, input) {
        const op = name.slice('mcp__chrome__'.length);
        if (op === 'new_page') {
          opened++;
          row =
            `${opened + 1}: ${url} [selected]` +
            (confirmed ? ' isolatedContext=' + input.isolatedContext : '');
        }
        const result = { content: [{ type: 'text', text: '1: about:blank\n' + row }] };
        if (op === 'new_page') {
          const key = trackLocalPage({ name, op, args: { url } }, result, turn.localPages, cwd);
          turn.localPages.get(key).session = 'new' + key;
        }
        return { result };
      },
    };
    for (let i = 0; i < 50; i++) await tool.execute((turn.tabCall = 'open-' + i), { url }, null, null, ctx);
    assert.equal(opened, confirmed ? 1 : 3);
    assert.equal(turn.localPages.size, confirmed ? 1 : 0);
  });
function fixture(t, goal = 'Create calendar.txt containing "July" from RULES.md.') {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  function write(p, text) {
    fs.writeFileSync(path.join(cwd, p), text);
  }
  write('RULES.md', 'Write July.');
  write('calendar.txt', 'July');
  const read = (p) =>
    receipt(
      'read',
      { content: [{ type: 'text', text: fs.readFileSync(path.join(cwd, p), 'utf8') }] },
      { path: p },
      cwd,
    );
  const s = begin('start', goal, cwd, 0);
  function step(last, seen = [], extra = {}) {
    s.i++;
    settleTurn(s, { last, seen, version: s.goalVersion || 0, task: s.workflow.active, ...extra }, { cwd });
  }
  return { s, cwd, read, write, step };
}
test('completion after a repair retains original work separately from final checks and outside model history', (t) => {
  const { s, cwd, step, read } = fixture(t, 'Create calendar.txt.');
  s.workflow.tasks[0].touched = ['calendar.txt'];
  step('Built the calendar layout.\n\nOld test claims.\nREADY', [read('calendar.txt')]);
  step('Correct the title.\nFIX', [read('calendar.txt')]);
  s.goalLoop.notes = [];
  assert.match(goalPrompt(s, {}, cwd), /Built the calendar layout/);
  step('Corrected the heading.\nREADY', [read('calendar.txt')]);
  assert.doesNotMatch(goalPrompt(s, {}, cwd), /Built the calendar layout|Corrected the heading/);
  step('Verified July.\nVERIFIED', [read('calendar.txt')]);
  const content = goalCard(s, cwd, true, false);
  assert.match(
    content,
    /Built the calendar layout.*Corrected the heading.*<file:.*calendar.txt>.*Verified July/s,
  );
  assert.doesNotMatch(content, /Old test claims|Receipts:/);
  const result = { role: 'custom', customType: 'loop-result', display: true, content };
  const next = { role: 'user', content: 'What next?' };
  assert.deepEqual(projectLoopContext([result, next], s).messages, [next]);
});
test('Ada: oversized writes and edits retain tool identity, outcome and path without leaking payloads or changing the session', (t) => {
  const { s } = fixture(t);
  const tag = `[pi-loop ${s.id} 1]`;
  for (const name of ['write', 'edit'])
    for (const failed of [true, false]) {
      const big = 'payload'.repeat(18000);
      const path = 'index.html';
      const original = [
        { role: 'user', content: tag },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'x'.repeat(60000) },
            { type: 'text', text: 'Build a tower game.' },
            {
              type: 'toolCall',
              id: 'old',
              name,
              arguments:
                name === 'write'
                  ? { path, content: big }
                  : { path, edits: [{ oldText: 'abc', newText: big }] },
            },
          ],
        },
        {
          role: 'toolResult',
          toolName: name,
          toolCallId: 'old',
          isError: failed,
          content: [{ type: 'text', text: failed ? 'Failed to save' : 'Saved index.html' }],
        },
      ];
      const copy = structuredClone(original);
      const out = projectLoopContext(original, s, tag, 48000, true).messages;
      assert.equal(out.length, 3);
      assert.equal(out[1].content.at(-1).arguments.path, path);
      assert.equal(out[1].content.at(-1).id, 'old');
      assert.deepEqual(out[2], original[2]);
      assert.deepEqual(original, copy);
      assert.ok(JSON.stringify(out).length < 4000);
      assert.match(JSON.stringify(out), /omitted/);
    }
});
test('Ada: a blind replacement of an already changed file needs a current read, not just an earlier version', (t) => {
  const { s, cwd, write, read } = fixture(t);
  s.workflow.tasks[0].touched = ['calendar.txt'];
  const turn = { task: 'goal', localPages: new Map(), pages: new Map(), seen: [] };
  const gate = () =>
    policy(s, { toolName: 'write', input: { path: 'calendar.txt', content: 'updated' } }, { cwd }, turn, []);
  assert.match(gate().reason, /already changed/);
  turn.seen = [read('calendar.txt')];
  assert.ok(!gate().reason);
  write('calendar.txt', 'different');
  assert.match(gate().reason, /already changed/);
});
test('Ada: scoped browser discovery and a visible button route survive a mistaken capability blocker once', (t) => {
  const { s, cwd, write, step } = fixture(
    t,
    'Test offline browser controls. Do not change files outside this workspace.',
  );
  write('index.html', '<button>Auto</button>');
  const grant = {
    task: 'goal',
    namespace: 'mcp__chrome__',
    session: 'fresh',
    file: 'index.html',
    version: version('index.html', cwd),
    view: 'x',
    labels: new Map([['1_11', 'auto']]),
  };
  const extra = {
    version: 0,
    task: 'goal',
    localPages: new Map([[2, grant]]),
    pages: new Map(),
    watch: { ui: true, batch: {}, stats: { mode: 'work' } },
    seen: [],
    browserTools: ['mcp__chrome__click'],
  };
  const gate = (code) => policy(s, { toolName: 'codemode', input: { code } }, { cwd }, extra, []);
  assert.ok(!gate('return await api("chrome click element by uid")').reason);
  assert.ok(gate('return await api("other service")').reason);
  assert.ok(gate('return await tools.mcp__chrome__evaluate_script({pageId:2,function:"()=>1"})').reason);
  assert.match(guidance(s, extra), /mcp__chrome__click/);
  const msg =
    'Could not use JS.\nBLOCKED: Need a pointer-click or JS-evaluate capability on the managed Chrome tab to engage autopilot.';
  step(msg, [], extra);
  assert.equal(s.phase, 'active');
  assert.match(s.next, /click/);
  step(msg, [], extra);
  assert.equal(s.phase, 'paused');
});
test('direct default: no protocol or planning round, independent current review and no implementation history in review context', (t) => {
  const { s, cwd, read, step } = fixture(t);
  const work = goalPrompt(s, {}, cwd);
  assert.ok(s.goalLoop);
  assert.doesNotMatch(work, /T1|taskResult|loop_checkpoint|PLAN ONLY/);
  const src = read('RULES.md'),
    out = read('calendar.txt');
  assert.equal(missingSources(s, [], cwd).length, 1);
  rememberSource(s, [src], src, cwd);
  assert.deepEqual(missingSources(s, [], cwd), []);
  s.workflow.tasks[0].touched = ['calendar.txt'];
  step('Inspected the specification.');
  assert.equal(s.phase, 'active');
  step('Read back July.\nREADY', [out]);
  assert.equal(s.workflow.stage, 'audit');
  const review = goalPrompt(s, {}, cwd);
  assert.doesNotMatch(review, /Read back July/);
  const msgs = projectLoopContext(
    [
      { role: 'assistant', content: 'previous verdict' },
      { role: 'user', content: review },
    ],
    s,
    `[pi-loop ${s.id} ${s.i}]`,
    48000,
    true,
  );
  assert.equal(msgs.messages.length, 1);
  const gate = policy(
    s,
    { toolName: 'write', input: { path: 'calendar.txt' } },
    { cwd },
    { pages: new Map(), localPages: new Map(), seen: [] },
    [],
  );
  assert.ok(gate.reason);
  step('Looks fine.\nVERIFIED', [src]);
  assert.notEqual(s.phase, 'complete');
  step('Saw July in the requested artifact.\nVERIFIED', [src, out]);
  assert.equal(s.phase, 'complete');
  assert.match(resultsText(s, cwd), /calendar.txt/);
});
test('changed source or result after READY invalidates review; a fresh failure sends the agent back to work', (t) => {
  const { s, cwd, write, read, step } = fixture(t);
  const ready = () => step('Result checked.\nREADY', [read('RULES.md'), read('calendar.txt')]);
  ready();
  write('RULES.md', 'July only');
  prepareGoal(s, cwd);
  assert.equal(s.workflow.stage, 'execute');
  ready();
  assert.equal(s.workflow.stage, 'audit');
  write('calendar.txt', 'June');
  step('OK.\nVERIFIED', [read('RULES.md'), read('calendar.txt')]);
  assert.equal(s.workflow.stage, 'execute');
  ready();
  assert.equal(s.workflow.stage, 'execute');
  write('calendar.txt', 'July');
  ready();
  step('Missing second example.\nFIX');
  assert.match(s.next, /second example/);
  assert.equal(s.workflow.stage, 'execute');
});
test('steering supersedes a stale verdict without creating another work item; resume preserves explicit scope', (t) => {
  const { s, read, cwd, step } = fixture(t);
  step('Saved July.\nREADY', [read('RULES.md'), read('calendar.txt')]);
  const x = revise(s, 'Cancel calendar.txt. Create dates.txt instead.', cwd);
  assert.equal(x.workflow.stage, 'execute');
  assert.equal(x.workflow.tasks.length, 1);
  assert.ok(x.forbiddenPaths.includes('calendar.txt'));
  assert.match(x.goal, /dates.txt/);
  settleTurn(x, { last: 'Checked.\nVERIFIED', seen: [], version: 0 }, { cwd });
  assert.equal(x.phase, 'active');
  halt(x, 'paused', 'operator');
  const again = continueRun(JSON.parse(JSON.stringify(x)), '', cwd);
  assert.equal(again.workflow.tasks.length, 1);
  assert.ok(again.goalLoop);
  assert.equal(again.goal, x.goal);
  assert.ok(!begin('start', '--board Build something', cwd, 0).goalLoop);
  assert.ok(begin('design', 'Build something', cwd, 0).design);
});
test('no proof, failed command, missing required test, or sensitive handoff can complete a goal', (t) => {
  const { s, step, read } = fixture(t, 'Read RULES.md. Run check.cjs.');
  step('Unchecked.\nREADY');
  assert.equal(s.workflow.stage, 'execute');
  step('Ready.\nREADY', [read('RULES.md')]);
  assert.equal(s.workflow.stage, 'execute');
  step('password: do-not-store\nREADY');
  assert.doesNotMatch(JSON.stringify(s), /do-not-store/);
  step('BLOCKED: Which account may be used?');
  assert.equal(s.phase, 'paused');
  assert.match(s.reason, /Which account/);
});
test('reading the brief twice cannot verify a build, but a request to review the brief can pass', (t) => {
  for (const build of [true, false]) {
    const { s, step, read } = fixture(t, (build ? 'Build the product described in' : 'Read') + ' RULES.md.');
    step('Read the brief.\nREADY', [read('RULES.md')]);
    step('Confirmed.\nVERIFIED', [read('RULES.md')]);
    assert.equal(s.phase, build ? 'active' : 'complete');
    if (build) {
      assert.equal(s.workflow.stage, 'execute');
      step('Read the brief and an unrelated file.\nREADY', [read('RULES.md'), read('calendar.txt')]);
      assert.equal(s.workflow.stage, 'execute');
    }
  }
});
test('meaningful partial work survives more than four dispatches; no future proof is manufactured', (t) => {
  const { s, step, read, write } = fixture(t);
  for (let i = 0; i < 9; i++) {
    write('calendar.txt', String(i));
    step('Investigating. Next check ' + i, [read('calendar.txt')]);
  }
  assert.equal(s.phase, 'active');
  assert.equal(s.goalLoop.notes.length, 3);
  assert.ok(!s.finalResult);
});
test('tab release needs live matching context, session, URL and ID; never retries a close on cancellation', async () => {
  const ns = 'mcp__chrome__',
    tab = { ns, url: 'file:///sample.html', context: 'expected', session: 'ephemeral' };
  const row = 'fixture (file:///sample.html) isolatedContext=expected';
  assert.ok(matchesTab(row, tab));
  for (const [listing, session, abort] of [
    [row.replace('expected', 'other'), 'ephemeral'],
    [row.replace('sample', 'other'), 'ephemeral'],
    [row, 'new-session'],
    [row, 'ephemeral', true],
    [row + '\n5: ' + row, 'ephemeral'],
    [row, 'ephemeral'],
  ]) {
    const turn = {
      version: 0,
      tabCall: 'a',
      tabs: new Map([[5, tab]]),
      localPages: new Map([[5, { session }]]),
    };
    const ctl = new AbortController();
    let count = 0;
    const tool = tabTool(() => ({ turn, s: { workflow: { stage: 'audit' } } }));
    const ctx = {
      tools: ['list_pages', 'close_page'].map((k) => ({ name: ns + k })),
      async executeTool(name, input) {
        if (abort) ctl.abort();
        const closing = name === ns + 'close_page';
        if (closing) {
          assert.deepEqual(input, { pageId: 5 });
          count++;
        }
        return {
          result: {
            content: [{ type: 'text', text: '1: about:blank\n' + (closing ? '' : '5: ' + listing) }],
          },
        };
      },
    };
    await tool.execute('a', {}, ctl.signal, null, ctx);
    assert.equal(count, Number(session === 'ephemeral' && listing === row && !abort));
    assert.equal(turn.tabs.size, 1 - count);
  }
});
