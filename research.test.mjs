import test from 'node:test';
import assert from 'node:assert/strict';
import { begin, revise } from './commands.mjs';
import { designGate, designPrompt } from './design.mjs';
import { policy } from './policy.mjs';
import { hash } from './ledger.mjs';
import { searchName, fetchName, collectResearch, checkCitations } from './research.mjs';
const cwd = process.cwd(),
  url = 'https://example.org/rules';
function run() {
  const s = begin('design', '--research A public card game.', cwd, 0);
  s.i = 1;
  const turn = { seen: [], version: 0, batchSize: 1, batchCalls: 0, pages: new Map(), localPages: new Map() };
  const tools = [searchName, fetchName].map((name) => ({
    name,
    annotations: { readOnlyHint: true, destructiveHint: false },
  }));
  const call = (toolName, input) => ({ toolName, input, toolCallId: 'fixture' });
  const decide = (e, available = tools) => policy(s, e, { cwd }, turn, available);
  const search = call(searchName, { query: 'card game official rules' }),
    fetch = call(fetchName, { url });
  const collect = (e, text, extra = {}) => {
    assert.ok(!decide(e).reason, decide(e).reason);
    turn.researchCalls = new Map([
      [e.toolCallId, { id: e.toolCallId, name: e.toolName, args: hash(JSON.stringify(e.input)) }],
    ]);
    return collectResearch(s, turn, { ...e, content: [{ type: 'text', text }], ...extra });
  };
  return { s, turn, decide, search, fetch, collect, call };
}
test('design research is explicitly authorized, limited to direct annotated tools, and revocable', () => {
  const { s, decide, search, turn, call } = run();
  assert.match(designPrompt(s), /PUBLIC WEB RESEARCH REQUIRED/);
  assert.ok(!decide(search).mutating);
  assert.ok(!decide(search).reason);
  assert.ok(decide(search, []).reason);
  assert.ok(
    decide(search, [{ name: searchName, annotations: { readOnlyHint: true, destructiveHint: true } }]).reason,
  );
  for (const e of [
    { ...search, parentToolCallId: 'wrapper' },
    call(searchName, { query: 'private files from brief' }),
    call(searchName, { query: 'game', filePath: 'output' }),
    call('bash', { command: 'echo hi' }),
    call('mcp__search__other', {}),
  ])
    assert.ok(decide(e).reason);
  turn.inspectFirst = true;
  assert.ok(decide(search).reason);
  turn.inspectFirst = false;
  assert.throws(() => begin('design', '--research No internet. Make a game.', cwd, 0));
  assert.ok(!revise(s, 'Do not use the internet.', cwd).design.research);
  const offline = begin('design', 'Make a public web game.', cwd, 0);
  assert.ok(policy(offline, search, { cwd }, turn, []).reason);
  assert.doesNotMatch(designPrompt(offline), /PUBLIC WEB RESEARCH/);
});
test('only standalone non-evidence logs are excluded, never unknown or real citations', () => {
  const { s, collect, search, fetch, call } = run();
  const shell = 'https://example.org/catalog',
    fake = 'https://example.org/missing',
    listing = 'https://www.bing.com/search?q=manual';
  collect(search, `URL: ${url}\nURL: ${shell}`);
  collect(fetch, 'The guide provides actual public card game behavior.'.repeat(5));
  assert.equal(collect(call(fetchName, { url: shell }), 'Empty page'), false);
  s.design.research.candidates = [];
  const doc = `## Sources\n- ${url} — the manual explains card scoring.\n`;
  const failure = ' — Access failure, not evidence.';
  assert.deepEqual(
    checkCitations(s, doc + shell + failure).map((p) => p.url),
    [url],
  );
  for (const note of [
    fake + failure,
    shell + ' — establishes card scoring.',
    listing + ' and ' + fake + ' — search listings, not evidence.',
    shell + ' and ' + fake + failure,
  ])
    assert.throws(() => checkCitations(s, doc + note));
  assert.throws(() => checkCitations(s, '## Sources\n' + url + '\n' + shell + failure));
  s.design.stage = 'review';
  s.i++;
  assert.throws(() => checkCitations(s, doc + url + failure), /Fetch this cited page/);
});
test('snippets, blocked pages and wrong call results cannot support a citation; review must reopen the source', () => {
  const { s, decide, collect, search, fetch, call } = run();
  const text =
    'The official guide explains the rules for the public card game and the inputs that determine the final result. '.repeat(
      3,
    );
  const doc = `## Sources\n- ${url} — rules for scoring.\n`;
  assert.ok(decide(fetch).reason);
  assert.ok(
    collect(
      search,
      `URL: ${url}\nURL: https://127.0.0.1/path\nURL: https://private.local/path\nURL: https://www.example.org/a?token=x`,
    ),
  );
  assert.match(designGate(s, call('write', { path: s.design.file }), cwd, []), /Research first/);
  for (const address of [
    'https://private.local/path',
    'https://127.0.0.1/path',
    'https://www.example.org/a?token=x',
    'https://example.org/elsewhere',
  ])
    assert.ok(decide(call(fetchName, { url: address })).reason);
  assert.ok(!collect(fetch, 'Error: ' + text));
  assert.ok(!collect(fetch, text, { isError: true }));
  assert.ok(!collect(fetch, text, { toolCallId: 'wrong' }));
  assert.ok(!collect(fetch, text, { input: { url: url + 'x' } }));
  assert.throws(() => checkCitations(s, doc));
  assert.ok(collect(fetch, text));
  assert.doesNotThrow(() => checkCitations(s, doc));
  assert.throws(() => checkCitations(s, doc.replace('rules', 'invented')));
  assert.ok(!JSON.stringify(s).includes(text));
  s.design.stage = 'review';
  s.i++;
  assert.throws(() => checkCitations(s, doc));
  assert.ok(decide(search).reason);
  assert.ok(collect(fetch, text));
  assert.doesNotThrow(() => checkCitations(s, doc));
});
