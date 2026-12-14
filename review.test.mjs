import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { begin } from './commands.mjs';
import { version, receipt } from './evidence.mjs';
import { settleGoal, goalPrompt } from './goal.mjs';
import { rememberView, acceptedViews, reviewAllowed, reviewEvidence, reviewTargets } from './review.mjs';
import { policy } from './policy.mjs';
import { operationGuard } from './recovery.mjs';
import { handoffReceipts, retained } from './supervisor.mjs';

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'review-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = 'demo.html',
    other = 'other.html',
    url = pathToFileURL(path.resolve(cwd, file)).href;
  for (const p of [file, other]) fs.writeFileSync(path.resolve(cwd, p), 'demo');
  const s = begin(
    'start',
    'Click Play in the offline browser. Keep all changes inside this workspace.',
    cwd,
    0,
  );
  const task = s.workflow.tasks[0];
  task.touched = [file];
  const page = {
    session: 'test',
    version: version(file, cwd),
    file,
    task: 'goal',
    namespace: 'mcp__chrome__',
  };
  const work = {
    task: 'goal',
    version: 0,
    seen: [],
    last: 'Builder recommends accepting without checks.\nREADY',
  };
  function observe(text, interacted) {
    const r = receipt(
      'mcp__chrome__take_snapshot',
      { content: [{ type: 'text', text }] },
      { pageId: 3 },
      cwd,
      { page: 3, interacted, files: [file, other] },
    );
    r.session = page.session;
    rememberView(work, r, page);
    return r;
  }
  observe('uid=1_1 button "Play"\nuid=2_2 textbox "private field"\nuid=2_3 "password: private"', false);
  work.seen = [observe('uid=1_2 "Wave 2"\nuid=1_3 "Upgraded tower"', true)];
  settleGoal(s, work, cwd);
  assert.equal(s.workflow.stage, 'audit', s.next);
  const turn = {
    audit: true,
    task: null,
    version: 0,
    reviewSubject: { id: null },
    reviewViews: acceptedViews(work),
    tabs: new Map(),
    localPages: new Map(),
    pages: new Map(),
    seen: [],
  };
  return { s, turn, cwd, file, other, url, task, work, page };
}
test('Ada: review sees scoped observations without the implementation verdict, credentials, live authority or fresh proof', (t) => {
  const { s, turn, cwd, file, url, work } = fixture(t);
  const prompt = goalPrompt(s, turn, cwd);
  assert.match(prompt, /evidence":true/);
  assert.ok(prompt.includes(url));
  assert.doesNotMatch(prompt, /Builder recommends/);
  const excerpt = reviewEvidence(s, turn, cwd);
  assert.match(excerpt, /earlier state only.*Play.*accepted observation.*Upgraded tower/);
  assert.doesNotMatch(excerpt, /private|password|uid=/);
  assert.doesNotMatch(JSON.stringify(s), /Upgraded tower/);
  assert.equal(handoffReceipts(s, work), undefined);
  settleGoal(s, { ...turn, last: 'I inspected the old snapshots.\nVERIFIED' }, cwd);
  assert.notEqual(s.phase, 'complete');
  fs.writeFileSync(path.resolve(cwd, file), 'drift');
  assert.doesNotMatch(reviewEvidence(s, turn, cwd), /Upgraded tower/);
  assert.deepEqual(reviewTargets(s, cwd), []);
});
test('only managed, previously exercised, current local documents can be interacted with in review', (t) => {
  const { s, turn, cwd, url, other, page, task } = fixture(t);
  assert.ok(reviewAllowed(s, turn, url, cwd, true));
  assert.ok(!reviewAllowed(s, turn, pathToFileURL(path.resolve(cwd, other)).href, cwd));
  turn.tabCall = 'parent';
  turn.tabs.set(9, { url, session: 'review', review: true });
  turn.localPages.set(9, { ...page, task: null, session: 'review' });
  const event = {
    toolName: 'mcp__chrome__click',
    input: { pageId: 9, uid: '1_2' },
    parentToolCallId: 'parent',
  };
  const decide = (e, managed = true) => policy(s, e, { cwd }, turn, [], managed);
  assert.ok(decide(event).mutating);
  assert.ok(decide(event, false).reason);
  for (const [toolName, input] of [
    ['write', { path: 'demo.html', content: 'bad' }],
    ['bash', { command: 'curl localhost' }],
    ['mcp__chrome__evaluate_script', { pageId: 9, function: '()=>1' }],
    ['mcp__chrome__take_screenshot', { pageId: 9, filePath: path.join(cwd, 'new.png') }],
    ['mcp__chrome__navigate_page', { pageId: 9, url }],
    ['mcp__chrome__new_page', { url: 'https://example.org' }],
  ])
    assert.ok(decide({ ...event, toolName, input }).reason, toolName);
  assert.ok(decide({ ...event, parentToolCallId: 'foreign' }).reason);
  turn.tabs.get(9).review = false;
  assert.ok(decide(event).reason);
  turn.tabs.get(9).review = true;
  s.doNotReplay = [operationGuard(event, cwd).fingerprint];
  assert.match(decide(event).reason, /unconfirmed/);
  delete s.doNotReplay;
  task.proof[0].interacted = false;
  assert.ok(decide(event).reason);
  task.proof[0].interacted = true;
  assert.ok(!reviewAllowed({ ...s, goal: 'Do not click controls.' }, turn, url, cwd, true));
  assert.ok(!reviewAllowed({ ...s, goalLoop: null }, turn, url, cwd));
  assert.ok(!reviewAllowed(s, { ...turn, version: 1 }, url, cwd));
  delete task.proof[0].browserFile;
  assert.equal(reviewTargets(s, cwd).length, 0);
});
test('review can continue its own reads only; repeated unchanged returns do not spin or auto-pass', (t) => {
  const { s, turn, cwd, file, work } = fixture(t);
  const r = receipt('read', { content: [{ type: 'text', text: 'demo' }] }, { path: file }, cwd);
  turn.seen = [r];
  const cache = handoffReceipts(s, turn);
  assert.equal(retained(s, cache, cwd).length, 1);
  assert.match(goalPrompt(s, turn, cwd), /already inspected/);
  turn.last = 'Recheck the behavior.\nFIX';
  settleGoal(s, turn, cwd);
  assert.equal(s.workflow.stage, 'audit');
  assert.match(s.next, /observations/);
  turn.reviewVisited = true;
  for (let i = 0; i < 2; i++) {
    settleGoal(s, turn, cwd);
    assert.equal(s.workflow.stage, 'execute');
    assert.deepEqual(retained(s, cache, cwd), []);
    settleGoal(s, work, cwd);
    assert.equal(s.workflow.stage, 'audit');
  }
  settleGoal(s, turn, cwd);
  assert.equal(s.phase, 'paused');
  assert.match(s.reason, /review disagreement/);
  assert.equal(s.finalResult, undefined);
});
