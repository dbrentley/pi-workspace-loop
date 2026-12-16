import test from 'node:test';
import assert from 'node:assert/strict';
import { designFindings, outstanding, quantitativeReview } from './completion.mjs';
import { calculate, calcTool, sample } from './calculation.mjs';
import { begin } from './commands.mjs';
import { researchGate, collectResearch, searchName, fetchName } from './research.mjs';
import { hash } from './ledger.mjs';
const spec = `## Behavior
Shared draw with identical cards.
A player catches 6 of 6.
The chance that at least one card wins is 97%.
Fractional credits. A whole-number deduction can never leave a decimal residue.
| Spots | pays at catches → | closed-form return |
|---|---|---|
| 6 | 3 → 3, 4 → 10, 5 → 60, 6 → 800 | 96.38% |
| 7 | 4 → 4, 5 → 30, 6 → 200, 7 → 2000 | provisional |
| 10 | 4 → 1, 5 → 4, 6 → 25, 7 → 150, 8 → 1000, 9 → 5000, 10 → 25000 | provisional |
## Acceptance criteria
For an exact 20-of-80 hypergeometric draw, return must be within **90–97%**. Monte Carlo with 200,000 rounds must agree to ±1 percentage point.`;
test('review directs independent quantitative investigation without assuming the meaning of arbitrary tables', () => {
  const findings = designFindings(spec)
    .map((x) => x.message)
    .join('\n');
  assert.match(findings, /Finish outstanding/);
  const checks = quantitativeReview(spec);
  assert.match(checks, /precision/);
  assert.match(checks, /uncertainty/);
  const [low, high] = calculate([
    'sample 80 20 200000 0 0 0 0 4 30 200 2000',
    'sample 80 20 200000 0 0 0 0 1 4 25 150 1000 5000 25000',
  ]);
  assert.equal((100 * low.mean).toFixed(2), '66.31');
  assert.equal((100 * high.mean).toFixed(2), '105.05');
  assert.equal((100 * high.standardError).toFixed(2), '4.48');
  const revised = spec
    .replace(/\| (7|10) \|.*\n/g, '')
    .replace('is 97%', 'depends on overlap and is different for copied cards')
    .replace('can never leave a decimal residue', 'preserves fractional residues')
    .replace(/Monte Carlo.*/, 'Enumerate all counts exactly.');
  assert.deepEqual(designFindings(revised), []);
  assert.match(quantitativeReview(revised.replace('96.38%', '95.00%')), /Recompute/);
  assert.match(
    quantitativeReview('## Acceptance criteria\nService availability must reach 99.95%.'),
    /Recompute/,
  );
  assert.equal(quantitativeReview('## Behavior\nSave a copy.'), '');
});
test('soft wraps do not hide test defects or turn closed history into a current deferral', () => {
  const body =
    spec
      .replace('Monte Carlo with 200,000 rounds must', 'Monte Carlo with 200,000 rounds\n  must')
      .replaceAll('| provisional |', '| computed |') +
    '\n\nRows were provisional in the prior document. The old\nprovisional values failed.';
  const issues = designFindings(body)
    .map((x) => x.message)
    .join(' ');
  assert.match(quantitativeReview(body), /sample uncertainty/);
  const repeat = 'Identical inputs share a common queue.\nAt least one succeeds 97% of the time.';
  assert.match(quantitativeReview(repeat), /shared vs independent/);
  assert.doesNotMatch(issues, /Finish outstanding/);
  assert.match(
    designFindings('## Behavior\nRequired settings remain provisional.')[0].message,
    /Finish outstanding/,
  );
});
test('ordinary choices, explicit scope limits and examples are not deferred work', () => {
  assert.deepEqual(
    designFindings(
      '## Behavior\nComplete.\n```\nTODO\n```\n## Out of scope\nAnalytics deferred to later.\n## Sources\nReference provisional.',
    ),
    [],
  );
  assert.ok(
    !outstanding('No remaining TODOs. Not deferred. Optional enhancement deferred to a later release.'),
  );
  assert.ok(outstanding('The developer must decide the rounding rule.'));
  assert.ok(
    !outstanding(
      'Implemented a todo app. Removed all TODOs. Retry unfinished jobs. Optional extension deferred to later.',
    ),
  );
});
test('sampling oracle, shorthand and partial arithmetic results', async () => {
  const v = sample(80, 20, 200000, [0, 0, 0, 3, 10, 60, 800]);
  assert.ok(Math.abs(v.mean - 0.963764) < 1e-6);
  assert.ok(Math.abs(1 / v.allHits - 7752.843) < 0.001);
  assert.ok(Math.abs(v.positive - 0.16158) < 0.00001);
  assert.deepEqual(calculate(['choose(5, 2)', 'sample 80 20 1000 0 3.8'])[0], 10);
  assert.throws(() => calculate(['sample 20 80 100 1 2']));
  assert.throws(() => calculate(['sample 20 2 0 1 2']));
  const active = { s: { design: {} }, turn: { version: 0, calc: true, calcCalls: new Set(['a', 'b']) } };
  const tool = calcTool(() => active);
  const response = await tool.execute('a', { expressions: ['1 0 /', '5 2 choose'] });
  assert.match(response.content[0].text, /"expression":1/);
  assert.match(response.content[0].text, /,10\]/);
  await assert.rejects(tool.execute('a', { expressions: ['1'] }));
  await tool.execute('b', { expressions: ['1'] });
});
test('public search expansion stays anchored and separate empty queries retain individual fallback URLs', () => {
  const s = begin('design', '--research Design a multi-card keno game', process.cwd(), 0);
  const turn = { version: 0, batchSize: 1 };
  const gate = (toolName, input) =>
    researchGate(s, { toolName, input, toolCallId: 'a' }, turn, { readOnlyHint: true });
  for (const query of [
    'keno paytable 20 spots',
    `keno player's guide`,
    'keno fractional payout "3.8 credits" 95%',
  ])
    assert.ok(!gate(searchName, { query }));
  for (const query of [
    'keno private data',
    'keno https://private.local',
    'keno 123456789',
    'fractional payout',
  ])
    assert.ok(gate(searchName, { query }));
  for (const query of ['keno play', 'keno rules']) {
    const input = { query };
    turn.researchCalls = new Map([['a', { id: 'a', name: searchName, args: hash(JSON.stringify(input)) }]]);
    collectResearch(s, turn, {
      input,
      toolName: searchName,
      toolCallId: 'a',
      content: [{ type: 'text', text: 'No results were found.' }],
    });
  }
  for (const q of ['keno+play', 'keno+rules'])
    assert.ok(!gate(fetchName, { url: 'https://www.bing.com/search?q=' + q, max_length: 14000 }));
  assert.ok(gate(fetchName, { url: 'https://www.bing.com/search?q=keno+extra' }));
});
