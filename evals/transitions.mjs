// Same nine synthetic Pi event sequences against an arbitrary checkout, not a model score.
// node evals/transitions.mjs [path-to-checkout]
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const load = (name) => import(pathToFileURL(path.resolve(process.argv[2] || '.', name + '.mjs')));
const { registerLoop } = await load('controller');
const { start } = await load('core');
const { validateTasks } = await load('workflow');
const { projectLoopContext } = await load('context');
// A paired projection benchmark, not provider accounting. Stay below both
// implementations' context caps so trimming cannot masquerade as deduplication.
function measureProjection() {
  const s = start('Inspect one offline log');
  const tag = `[pi-loop ${s.id} 1]`;
  const messages = [{ role: 'user', content: tag }];
  const body = 'x'.repeat(9100) + '\n[Loop receipt 0123456789abcdef from read. Cite this id]';
  for (const id of ['one', 'two', 'three'])
    messages.push(
      { role: 'assistant', content: [{ type: 'toolCall', id, name: 'read', arguments: { path: 'log.md' } }] },
      { role: 'toolResult', toolName: 'read', toolCallId: id, content: [{ type: 'text', text: body }] },
    );
  const out = projectLoopContext(messages, s, tag, 48000, true)?.messages || messages;
  assert.equal(out.length, messages.length);
  assert.equal(out.at(-1).content[0].text, body);
  return {
    originalBytes: Buffer.byteLength(JSON.stringify(messages)),
    projectedBytes: Buffer.byteLength(JSON.stringify(out)),
  };
}
const cwd = mkdtempSync(path.join(tmpdir(), 'loop-matrix-'));
const routes = {
  O: { toolName: 'codemode', input: { code: 'return await tools.read({path:"manifest.txt"})' } },
  R: { toolName: 'bash', input: { command: 'git status --short --untracked-files=no' } },
};
async function run(sequence) {
  let saved = start('Read manifest.txt and report the local version.', null, null, cwd);
  Object.assign(saved, {
    phase: 'paused',
    pid: 0,
    inFlight: false,
    quarantine: {
      finding: 'Unknown legacy shell operation',
      journal: {
        paths: [],
        opaque: true,
        operations: [{ tool: 'bash', id: 'synthetic', iteration: 520, result: 'returned' }],
      },
    },
    workflow: {
      stage: 'execute',
      route: 'specified',
      sources: [],
      tasks: validateTasks([
        {
          id: 'T1',
          outcome: 'Report the local version',
          requirement: 'Read manifest.txt',
          acceptance: 'Inspect the offline manifest.txt and report its version.',
          criteria: [{ kind: 'file', path: 'manifest.txt', contains: '2.0.2' }],
          dependsOn: [],
        },
      ]),
    },
  });
  const db = {
    get: () => structuredClone(saved),
    put: (s) => {
      s.rev = (s.rev || 0) + 1;
      saved = structuredClone(s);
    },
    close() {},
  };
  let cmd,
    callId = 0,
    prompt;
  const h = {};
  const ctx = { cwd, isIdle: () => true, hasPendingMessages: () => false, abort() {}, ui: { notify() {} } };
  registerLoop(
    {
      on: (k, v) => (h[k] = v),
      registerCommand: (_, c) => (cmd = (arg) => c.handler(arg, ctx)),
      sendUserMessage: (s) => {
        prompt = s;
      },
      getAllTools: () => [],
    },
    () => db,
  );
  h.session_start({}, ctx);
  await cmd('resume');
  let proof,
    denied = 0;
  try {
    for (let i = 0; i < 2; i++) {
      for (let n = 0; !prompt && n < 100; n++) await new Promise((r) => setTimeout(r, 10));
      assert.match(prompt, /OFFLINE TASK/);
      h.before_agent_start({ prompt }, ctx);
      prompt = null;
      const invoke = (spec) => {
        h.turn_start();
        const e = { ...spec, toolCallId: 'mock' + ++callId };
        return { e, gate: h.tool_call(e, ctx) };
      };
      const deny = (key) => {
        const { gate } = invoke(routes[key]);
        assert.equal(gate.block, true);
        denied++;
        return gate.terminate;
      };
      if (sequence[0] !== '-') assert.ok(!deny(sequence[0]));
      const { e, gate } = invoke({ toolName: 'read', input: { path: 'manifest.txt' } });
      assert.ok(!gate?.block);
      const data = h.tool_result({
        ...e,
        content: [{ type: 'text', text: readFileSync(path.join(cwd, 'manifest.txt'), 'utf8') }],
        isError: false,
      });
      const id = /Loop receipt (\w+)/.exec(data.content.at(-1).text)[1];
      if (proof) assert.equal(id, proof);
      proof = id;
      const cut = sequence[1] !== '-' && deny(sequence[1]);
      if (!cut)
        h.message_end(
          {
            message: {
              role: 'assistant',
              stopReason: 'stop',
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    task: 'T1',
                    taskResult: 'verified',
                    action: 'Read version 2.0.2',
                    checks: [
                      { tool: 'read', id, match: '2.0.2', note: 'Measured from the current manifest' },
                    ],
                  }),
                },
              ],
            },
          },
          ctx,
        );
      h.agent_settled({ aborted: false }, ctx);
      if (saved.phase !== 'active' || saved.workflow.stage === 'audit') break;
    }
    assert.equal(saved.quarantine.journal.operations.length, 1);
    return {
      sequence,
      proof,
      turns: saved.i,
      denied,
      state: saved.workflow.tasks[0].state,
      phase: saved.phase === 'paused' ? 'paused' : saved.workflow.stage,
    };
  } finally {
    h.session_shutdown();
  }
}
try {
  writeFileSync(path.join(cwd, 'manifest.txt'), 'Release: 2.0.2');
  const choices = ['-', 'O', 'R'];
  const rows = await Promise.all(choices.flatMap((a) => choices.map((b) => run(a + b))));
  console.table(rows);
  const projection = measureProjection();
  console.log('Three identical reads:', projection);
  assert.equal(new Set(rows.map((x) => x.proof)).size, 1);
  assert.equal(
    rows.filter((r) => r.phase === 'audit' && r.state === 'verified' && r.turns === 1).length,
    9,
    'Every route must still permit reporting the real measurement',
  );
  assert.ok(
    projection.projectedBytes < projection.originalBytes / 2,
    'Repeated unchanged data should be represented once',
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
