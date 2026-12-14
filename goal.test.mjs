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
import { resultsText } from './results.mjs';
import { tabTool, matchesTab } from './tabs.mjs';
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
