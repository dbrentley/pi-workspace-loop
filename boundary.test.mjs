import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { policy } from './policy.mjs';
import { start } from './core.mjs';
import { revise } from './commands.mjs';
import { browserCall, shotTargets, savedShot, capturePath, captureTool } from './local-checks.mjs';
import { canvasProbe, pixelTool } from './visual.mjs';

const restriction = 'Do not publish or change files outside this workspace.';
function fixture(t, scope = restriction) {
  const root = mkdtempSync(path.join(tmpdir(), 'loop-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'project');
  mkdirSync(cwd);
  mkdirSync(path.join(root, 'other'));
  writeFileSync(path.join(root, 'other', 'keep'), 'do not edit');
  writeFileSync(path.join(cwd, 'index.html'), '<title>Page</title>');
  const s = start('Verify browser controls. ' + scope, null, null, cwd);
  s.workflow = {
    stage: 'execute',
    active: 'T1',
    sources: [],
    tasks: [
      {
        id: 'T1',
        state: 'doing',
        outcome: 'Verify controls',
        requirement: 'Interact with page',
        acceptance: 'Verify controls in a browser',
        dependsOn: [],
        proof: [],
      },
    ],
  };
  const turn = { pages: new Map(), localPages: new Map(), seen: [], missing: new Set() };
  const gate = (toolName, input, state = s) =>
    policy(state, { toolName, toolCallId: 'id', input }, { cwd }, turn, []);
  return { root, cwd, gate, turn, s };
}

test('workspace writes validate actual Pi path syntax, missing parents, links and explicit browser destinations', (t) => {
  const { cwd, root, gate } = fixture(t);
  const outside = path.join(root, 'other', 'keep');
  symlinkSync(path.join(root, 'other'), path.join(cwd, 'escape'), 'junction');
  linkSync(outside, path.join(cwd, 'alias'));
  const paths = [
    '@../other/keep',
    '../other/new/display.md',
    outside,
    'escape/write',
    'escape/nested/write',
    'alias',
    '~/outside',
    'file:///tmp/outside',
    'C:\\Users\\other\\outside',
    '/tmp/outside',
  ];
  if (process.platform !== 'win32') {
    symlinkSync(path.join(root, 'other', 'new-file'), path.join(cwd, 'dangling'));
    paths.push('dangling');
  }
  for (const file of paths) {
    for (const tool of ['write', 'edit'])
      assert.match(gate(tool, { path: file }).reason || '', /workspace/i, file);
    assert.match(
      gate('mcp__chrome_devtools__take_screenshot', { pageId: 1, filePath: file }).reason || '',
      /workspace/i,
      file,
    );
  }
  for (const file of ['index.html', 'new/nested dir/log.txt', path.join(cwd, 'out.log')])
    assert.equal(gate('write', { path: file }).mutating, true);
  assert.ok(!gate('read', { path: outside }).reason); // a supplied input is not an output
});

test('strict workspace scope denies cleanup, redirection and opaque workarounds before execution, not on a permission pause', (t) => {
  const { gate, cwd, turn } = fixture(t);
  for (const command of [
    'rm -f /tmp/old-check.log',
    'rm -rf /tmp/work',
    'cd .. && rm keep',
    'echo ok > ../other/keep',
    'node check.cjs && rm -f "$HOME/keep"',
    'python3 -c "print(123)"',
    'node check.cjs | tail -4',
    'Remove-Item ..\\other\\keep',
  ]) {
    const result = gate(command.startsWith('Remove') ? 'powershell' : 'bash', { command });
    assert.match(result.reason || '', /workspace/i, command);
    assert.ok(!result.pause);
  }
  assert.match(
    gate('codemode', { code: 'return await tools.bash({command:"rm -f /tmp/log"})' }).reason || '',
    /workspace/i,
  );
  assert.ok(!gate('bash', { command: 'rg -n control index.html | head -20' }).reason);
  const url = pathToFileURL(path.join(cwd, 'index.html')).href;
  assert.ok(!gate('mcp__chrome_devtools__new_page', { url }).reason);
  turn.localPages.set(1, url);
  assert.ok(gate('mcp__chrome_devtools__take_screenshot', { pageId: 1, filePath: 'shot.png' }).reason);
  assert.ok(
    !gate('mcp__chrome_devtools__take_screenshot', { pageId: 1, filePath: path.join(cwd, 'shot.png') })
      .reason,
  );
  const test = gate('bash', { command: 'node tests/controls.cjs' });
  assert.ok(test.wrapper || /workspace/i.test(test.reason)); // no silent downgrade to an unrestricted shell
});

test('Chrome suffix negotiation cannot overwrite or attribute another path, link or unrelated saved image', (t) => {
  const { cwd, root, gate, turn } = fixture(t);
  turn.localPages.set(1, 'scoped');
  const a = { pageId: 1, filePath: path.join(cwd, 'sample.png') };
  const alternate = path.join(cwd, 'sample.webp');
  const before = shotTargets(a, cwd);
  assert.ok(before.includes(alternate));
  const report = (p) => ({ content: [{ type: 'text', text: `Saved screenshot to ${p}.` }] });
  writeFileSync(alternate, 'webp');
  assert.equal(savedShot(before, report(alternate), cwd), 'sample.webp');
  assert.match(gate('mcp__chrome__take_screenshot', a).reason, /already exists/);
  assert.ok(!gate('mcp__chrome__take_screenshot', { ...a, format: 'png' }).reason);
  for (const p of [path.join(root, 'other', 'sample.webp'), path.join(cwd, 'other.webp'), a.filePath])
    assert.ok(!savedShot(before, report(p), cwd));
  assert.ok(!savedShot(before, { ...report(alternate), isError: true }, cwd));
  assert.ok(
    !savedShot(before, { content: [...report(alternate).content, ...report(alternate).content] }, cwd),
  );
  linkSync(alternate, path.join(cwd, 'linked'));
  assert.ok(!savedShot(before, report(alternate), cwd));
});

test('only the exact legacy backtick probe is recognized, not interpolation or a sibling call', () => {
  const call = (code) => browserCall({ toolName: 'codemode', input: { code } });
  const valid =
    'return await tools.mcp__chrome__evaluate_script({"pageId":17,"function":`' + canvasProbe + '`})';
  assert.equal(call(valid).args.function, canvasProbe);
  for (const bad of [
    valid + '; other()',
    valid.replace('let total', '${other()}let total'),
    valid.replace('total=0', 'total=1'),
    valid.replace('17', '17,"args":[]'),
  ])
    assert.ok(!call(bad));
});

test('a literal browser result may be returned via one local binding, never an expression or second action', () => {
  const parse = (code) => browserCall({ toolName: 'codemode', input: { code } });
  const invoke = 'await tools.mcp__chrome__press_key({"pageId":6,"key":"g"})';
  assert.deepEqual(parse(`const r = ${invoke}; return r;`), parse(`return ${invoke};`));
  for (const code of [
    `const r = ${invoke}; return other;`,
    `const r = ${invoke}; ${invoke}; return r;`,
    `const r = ${invoke}; return r.value;`,
    `const r = ${invoke}; return r; other()`,
    `const r = ${invoke.replace('6', 'other()')}; return r;`,
  ])
    assert.equal(parse(code), null);
});

test('automatic captures stay in the requested directory and do not overwrite earlier frames', async (t) => {
  const { cwd, root } = fixture(t);
  mkdirSync(path.join(cwd, 'shots'));
  const first = path.join(cwd, 'shots', 'it7-build.png');
  assert.equal(capturePath(cwd, 'shots/it7-', 'build'), first);
  writeFileSync(first, 'protected');
  const next = capturePath(cwd, 'shots/it7-', 'build');
  assert.equal(path.dirname(next), path.dirname(first));
  assert.match(path.basename(next), /^it7-build-[a-f0-9-]+\.png$/);
  symlinkSync(path.join(root, 'other'), path.join(cwd, 'linked'), 'junction');
  for (const prefix of ['linked/it-', '../', '/tmp/', 'missing/'])
    assert.ok(!capturePath(cwd, prefix, 'build'));
  for (const scene of ['../write', 'a/b', 'x.png', '..', 'x\\y', '']) assert.ok(!capturePath(cwd, '', scene));
  const page = { task: 'T1', session: 'one', namespace: 'mcp__chrome__' };
  const turn = { capture: {}, version: 0, task: 'T1', captureCall: 'id', localPages: new Map([[1, page]]) };
  const s = { goalVersion: 1 };
  const tool = captureTool(() => ({ s, turn }));
  const ctx = {
    cwd,
    tools: [{ name: 'mcp__chrome__take_screenshot' }],
    executeTool() {
      assert.fail('stale grant');
    },
  };
  const run = () => tool.execute('id', { pageId: 1, scene: 'build' }, undefined, null, ctx);
  await run();
  s.goalVersion = 0;
  turn.task = 'T2';
  await run();
  turn.task = 'T1';
  turn.cutout = 'investigation';
  await run();
});

test('pixel tool has no independent browser authority and cannot run after steering', async () => {
  const turn = {
    pixels: true,
    version: 0,
    localPages: new Map([[1, { version: 'v', namespace: 'mcp__chrome__' }]]),
    pixelCall: 'id',
  };
  const s = { goalVersion: 1 };
  let count = 0;
  const tool = pixelTool(() => ({ turn, s }));
  const ctx = {
    tools: [{ name: 'mcp__chrome__evaluate_script' }],
    executeTool() {
      count++;
    },
  };
  await tool.execute('id', { pageId: 1 }, undefined, null, ctx);
  s.goalVersion = 0;
  await tool.execute('wrong', { pageId: 1 }, undefined, null, ctx);
  await tool.execute('id', { pageId: 2 }, undefined, null, ctx);
  await tool.execute('id', { pageId: 1 }, undefined, null, { ...ctx, tools: [] });
  assert.equal(count, 0);
});

test('operator scope applies to existing boards and steering; it does not turn ordinary goals into read-only work', (t) => {
  const { s, gate, cwd } = fixture(t, '');
  const e = { command: 'node check.cjs' };
  assert.equal(gate('bash', e).mutating, true);
  const revised = revise(s, restriction, cwd);
  assert.match(gate('bash', e, revised).reason || '', /workspace/i);
  assert.equal(gate('edit', { path: 'index.html' }, revised).mutating, true);
  revised.workflow.stage = 'audit';
  assert.ok(gate('write', { path: 'inside' }, revised).reason);
  assert.ok(gate('bash', { command: 'ls' }, revised).reason);
});
