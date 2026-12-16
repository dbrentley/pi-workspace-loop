import test from 'node:test';
import assert from 'node:assert/strict';
import { begin, continueRun } from './commands.mjs';
import { designPrompt, finishDesign } from './design.mjs';
import { hash } from './ledger.mjs';
import { policy } from './policy.mjs';
import { searchName, fetchName, collectResearch, checkCitations } from './research.mjs';
const cwd = process.cwd();
function fixture() {
  let s = begin(
    'design',
    '--research Research current IGT 20-card multi-card keno machines and refine the existing design based on your findings.',
    cwd,
    0,
  );
  s.i = 1;
  const turn = { version: 0, batchSize: 1, batchCalls: 0, seen: [], pages: new Map(), localPages: new Map() };
  const tools = [searchName, fetchName].map((name) => ({
    name,
    annotations: { readOnlyHint: true, destructiveHint: false },
  }));
  const decide = (name, input) =>
    policy(s, { toolName: name, input, toolCallId: 'id' }, { cwd }, turn, tools);
  const result = (name, input, text) => {
    assert.ok(!decide(name, input).reason, decide(name, input).reason);
    turn.researchCalls = new Map([['id', { id: 'id', name, args: hash(JSON.stringify(input)) }]]);
    return collectResearch(s, turn, {
      toolCallId: 'id',
      toolName: name,
      input,
      content: [{ type: 'text', text }],
    });
  };
  return { s, turn, decide, result };
}
test('Ada search variants and bounded presentation options work without enabling private words or arbitrary URLs', () => {
  const { decide, result } = fixture();
  for (const query of [
    'IGT keno 20 cards multi card game rules',
    'IGT 20-card multi-card keno machine official rules',
    'IGT keno rules manual 20 cards',
  ])
    assert.ok(!decide(searchName, { query, max_results: 10, region: 'us-en' }).reason);
  const bad = decide(searchName, { query: 'IGT keno 20 cards confidential' });
  assert.match(bad.reason, /IGT keno 20 cards/);
  assert.doesNotMatch(bad.reason, /confidential/);
  const url = 'https://example.org/guide';
  result(searchName, { query: 'IGT keno' }, 'URL: ' + url);
  assert.ok(!decide(fetchName, { url, max_length: 6000, parse_mode: 'main' }).reason);
  for (const max_length of [20000, 30000])
    assert.match(decide(fetchName, { url, max_length }).reason, /invalid max_length.*16000/);
  assert.ok(!decide(fetchName, { url, max_length: 16000 }).reason);
  for (const opts of [
    { max_length: 1000000 },
    { backend: 'curl' },
    { start_index: -1 },
    { filePath: 'a' },
    { parse_mode: 'script' },
  ])
    assert.ok(decide(fetchName, { url, ...opts }).reason);
});
test('empty search gives an exact second discovery route; neither snippets nor arbitrary hosts count as research', () => {
  const { s, turn, decide, result } = fixture();
  const query = 'IGT keno';
  const backup = 'https://www.bing.com/search?q=IGT+keno';
  assert.ok(decide(fetchName, { url: backup }).reason);
  assert.equal(
    result(
      searchName,
      { query },
      'No results were found for your search query. This could be due to DuckDuckGo bot detection.',
    ),
    false,
  );
  assert.ok(designPrompt(s).includes(backup));
  assert.ok(decide(fetchName, { url: backup + '+private' }).reason);
  const listings =
    '1. example.org https://www. example .org › games › keno Game rules and payouts.\n2. localhost https://localhost/ Bad source.\n3. example.net https://evil.example.org Fake result.';
  assert.ok(result(fetchName, { url: backup }, listings));
  assert.equal(s.design.research.pages.length, 0);
  assert.throws(() => checkCitations(s, '## Sources\n' + backup + ' — search results.'));
  assert.ok(decide(fetchName, { url: 'https://evil.example.org/' }).reason);
  assert.ok(decide(fetchName, { url: 'https://www.example.org/unknown' }).reason);
  const url = 'https://www.example.org/games/keno';
  assert.ok(designPrompt(s).includes(url));
  s.design.research = structuredClone(s.design.research);
  assert.ok(
    result(
      fetchName,
      { url, max_length: 4000 },
      'The official guide on a real page explains what the player sees after a draw. '.repeat(4),
    ),
  );
  assert.doesNotThrow(() => checkCitations(s, '## Sources\n' + url + ' — shared draw.'));
  s.design.stage = 'review';
  s.i++;
  assert.throws(() => checkCitations(s, '## Sources\n' + url + ' — shared draw.'));
});
test('bounded parallel search calls are correlated by ID; mixed calls and unmatched results never grant URLs', () => {
  const { s, turn, decide } = fixture();
  const input = { query: 'IGT keno' };
  turn.batchSize = 2;
  assert.ok(decide(searchName, input).reason);
  turn.researchBatch = true;
  assert.ok(!decide(searchName, input).reason);
  turn.batchCalls = 1;
  assert.ok(!decide(searchName, input).reason);
  turn.researchCalls = new Map(
    ['a', 'b'].map((id) => [id, { id, name: searchName, args: hash(JSON.stringify(input)) }]),
  );
  const answer = (id, slug) =>
    collectResearch(s, turn, {
      toolCallId: id,
      toolName: searchName,
      input,
      content: [{ type: 'text', text: `URL: https://example.org/${slug}` }],
    });
  assert.ok(answer('b', 'second'));
  assert.ok(!answer('b', 'wrong'));
  assert.ok(answer('a', 'first'));
  assert.deepEqual(s.design.research.candidates, ['https://example.org/first', 'https://example.org/second']);
});
test('provider restrictions and page shells cannot be bypassed by fallback', () => {
  const { s, result } = fixture();
  s.goal += ' Use DuckDuckGo only.';
  result(searchName, { query: 'IGT keno' }, 'No results were found.');
  assert.ok(!s.design.research.backup);
  const url = 'https://example.org/guide';
  result(searchName, { query: 'IGT keno' }, 'URL: ' + url);
  assert.ok(!result(fetchName, { url }, 'No content.\n[Content info:' + 'x'.repeat(200) + ']'));
  assert.equal(s.design.research.pages.length, 0);
});
test('missing sources never turn into a request to quote a nonexistent document, including a legacy resume', () => {
  const { s } = fixture();
  for (let i = 0; i < 4 && s.phase === 'active'; i++) finishDesign(s, '', [], cwd);
  assert.equal(s.phase, 'paused');
  assert.match(s.reason, /research/i);
  assert.doesNotMatch(s.reason, /stage marker|QUOTE/);
  s.next = 'Use the stage marker and a QUOTE line from the saved spec.';
  const recovered = continueRun(s, '', cwd);
  assert.doesNotMatch(designPrompt(recovered), /Last checkpoint: Use the stage marker/);
  assert.equal(recovered.design.claimed, false);
});
