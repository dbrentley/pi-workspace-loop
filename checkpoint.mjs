// The model proposes an outcome, never a state transition or a receipt body.
// Schema lives here rather than in every work prompt. Unavailable outside a run.
import { clean } from './core.mjs';
import { current } from './evidence.mjs';
import { assembleVisual } from './visual-bank.mjs';
import { settleTurn } from './settlement.mjs';

export const checkpointName = 'loop_checkpoint';
const text = { type: 'string' };
const choices = (...values) => ({ type: 'string', enum: values });
const list = (items) => ({ type: 'array', items });
const shape = (properties, ...required) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const task = shape(
  {
    id: text,
    outcome: text,
    requirement: text,
    acceptance: text,
    dependsOn: list(text),
    inputs: list(text),
    offline: { type: 'boolean' },
    criteria: list(
      shape(
        {
          kind: choices('file', 'run', 'execution', 'browser', 'console', 'source', 'increase'),
          path: text,
          contains: text,
          url: text,
        },
        'kind',
      ),
    ),
  },
  'id',
  'outcome',
  'requirement',
  'acceptance',
  'dependsOn',
);
const stages = {
  intake: ['specified', 'design', 'research'],
  plan: ['plan'],
  execute: ['working', 'verified', 'amend'],
  audit: ['complete', 'amend'],
};
const parameters = shape(
  {
    result: choices(...new Set(Object.values(stages).flat()), 'blocked'),
    summary: text,
    next: text,
    need: choices('permission', 'input', 'decision', 'uncertain-effect'),
    evidence: list(text),
    citations: list(shape({ id: text, match: text, note: text }, 'id', 'match', 'note')),
    sources: list(shape({ id: text, summary: text, match: text }, 'id', 'summary', 'match')),
    tasks: list(task),
    waitFor: list(text),
    reopen: list(text),
    unmet: text,
    brief: shape({ risk: text, mustNotBreak: text, assumptions: list(text) }),
    decision: shape({ kind: choices('assumption', 'inference'), description: text }, 'kind', 'description'),
  },
  'result',
  'summary',
);

function checksFor(p, turn, cwd) {
  const receipts = new Map(turn.seen.filter((r) => current(r, cwd)).map((r) => [r.digest, r]));
  const items = [...(p.evidence || []).map((id) => ({ id })), ...(p.citations || [])];
  if (!items.length && receipts.size === 1) items.push({ id: receipts.keys().next().value });
  if (!items.length) throw Error('Identify the evidence for this claim. ' + options(receipts));
  // A before/after UI journey can include a superseded snapshot. For
  // partial progress only, keep the cited current successor on that page.
  // Never drop an unknown ID, explicit quotation or completion requirement.
  const retained = items.filter(({ id, match, note }) => {
    const before = turn.supersededUI?.get(id);
    if (
      !before?.session ||
      p.result !== 'working' ||
      receipts.has(id) ||
      match !== undefined ||
      note !== undefined
    )
      return true;
    return !items.some((item) => {
      const r = receipts.get(item.id);
      return r?.kind === 'browser' && r.page === before.page && r.session === before.session && r.interacted;
    });
  });
  return retained.map(({ id, match, note }) => {
    const r = receipts.get(id);
    if (!r) throw Error('Missing or stale evidence. ' + options(receipts));
    // ID selects the authentic observation. Do not ask Pi to copy its output
    // into another message. A supplied citation still has to match verbatim.
    return { id, tool: r.name, match, note: note ?? p.summary };
  });
}
function options(receipts) {
  return receipts.size
    ? 'Current IDs: ' +
        [...receipts.values()]
          .slice(-12)
          .map((r) => r.digest + ' ' + (r.subject || r.name))
          .join('; ')
    : 'Inspect the current result first.';
}
function proposal(s, turn, p, cwd) {
  const stage = s.workflow.stage,
    summary = clean(p.summary, 'summary');
  const allowed = stages[stage] || [];
  if (p.result === 'blocked') {
    const next = clean(p.next, 'needed input');
    if (!['permission', 'input', 'decision', 'uncertain-effect'].includes(p.need))
      throw Error(
        'Identify the missing input, authority, decision or unsafe duplicate effect. A blocked tool or failing check alone is not a blocker.',
      );
    return stage === 'execute'
      ? {
          task: turn.task,
          taskResult: 'blocked',
          action: summary,
          next,
          checks: [],
          blocker: { kind: p.need },
        }
      : { blocked: next };
  }
  if (!allowed.includes(p.result)) throw Error(`Expected ${allowed.join(' or ')} at ${stage}.`);
  if (stage === 'intake')
    return { route: p.result, reason: summary, sources: p.sources, tasks: p.tasks, brief: p.brief };
  if (stage === 'plan') return { tasks: p.tasks, brief: p.brief };
  if (p.result === 'amend') {
    if (!p.tasks?.length && !p.waitFor?.length && !p.reopen?.length)
      throw Error('Name a prerequisite or a real regression to reopen.');
    return { reason: summary, unmet: p.unmet, addTasks: p.tasks, waitFor: p.waitFor, reopen: p.reopen };
  }
  const checks = checksFor(p, turn, cwd);
  if (stage === 'audit') return { state: 'done', action: summary, checks };
  return {
    task: turn.task,
    taskResult: p.result,
    action: summary,
    checks,
    remaining: p.result === 'working' ? clean(p.next, 'unmet condition') : undefined,
    decision: p.decision && {
      kind: p.decision.kind,
      description: clean(p.decision.description, 'decision').slice(0, 360),
    },
  };
}

// Preview on a private snapshot so an invalid call can be corrected in the
// same work session. The live gate runs again *after* Pi drains the batch.
function propose(s, turn, p, ctx) {
  // Execute has exactly one active task. Never map in reverse or skip audit.
  if (
    p.result === 'complete' &&
    s.workflow.stage === 'execute' &&
    turn.task &&
    s.workflow.active === turn.task &&
    !p.tasks &&
    !p.reopen &&
    !p.waitFor &&
    !p.need &&
    !p.next
  )
    p = { ...p, result: 'verified' };
  const assembled = assembleVisual(s, turn, p, ctx.cwd);
  if (assembled) p = { ...p, evidence: assembled };
  const report = proposal(s, turn, p, ctx.cwd);
  const copy = structuredClone(s);
  copy.events = [];
  settleTurn(copy, { ...turn, proposal: report }, ctx);
  const accepted =
    copy.events.some((e) => ['route', 'board', 'report'].includes(e.kind)) ||
    (report.blocked && copy.phase === 'paused' && copy.reason === report.blocked);
  if (!accepted) throw Error(copy.next || 'Check the current work before reporting.');
  if (report.taskResult === 'verified' && !copy.events.some((e) => e.kind === 'verified'))
    throw Error(copy.next);
  if (report.state === 'done' && copy.phase !== 'complete') throw Error(copy.next);
  return report;
}
export function checkpointTool(active) {
  const reply = (text, terminate = false) => ({ content: [{ type: 'text', text }], details: {}, terminate });
  return {
    name: checkpointName,
    label: 'Loop checkpoint',
    defaultActive: false,
    exposure: 'direct',
    executionMode: 'sequential',
    description:
      'End the current loop work item. Use only as a standalone final tool call. Give a specific measured summary. evidence = receipt IDs (omit for one unambiguous receipt). next = remaining condition or input needed. An assumption or inference is not proof.',
    parameters,
    async execute(id, p, signal) {
      const { s, turn, ctx } = active();
      if (
        !turn?.native ||
        turn.checkpointCall !== id ||
        turn.version !== (s.goalVersion || 0) ||
        turn.proposal ||
        signal?.aborted
      )
        return reply('No active checkpoint for this call.', true);
      delete turn.checkpointCall;
      // On explicit resume, an empty account dashboard is not a check of
      // the browser runner. Suggest one same-service refresh, not a start.
      if (
        p.result === 'blocked' &&
        p.need === 'uncertain-effect' &&
        turn.activation?.preflight &&
        !turn.cutout &&
        !turn.refreshOffered &&
        turn.refreshTools?.length &&
        /identity|duplicate|active (?:script|runner)|running script/i.test(p.next || '')
      ) {
        const route = turn.refreshTools.find(
          (name) =>
            !turn.seen.some((r) => r.kind === name) &&
            turn.seen.some(
              (r) =>
                r.observed &&
                r.telemetry?.listed &&
                r.telemetry.data.runtime === null &&
                r.kind.split('__')[1] === name.split('__')[1],
            ),
        );
        if (route) {
          turn.refreshOffered = true;
          return reply(
            `The account snapshot did not check the live runner. If authorized and available, refresh ${route} once for the same target before blocking. Do not start or reload. If unavailable or unnamed, submit blocked with the specific gap; no more account polling.`,
          );
        }
      }
      try {
        turn.proposal = propose(s, turn, p, ctx);
        const trimmed =
          p.result === 'working' &&
          turn.proposal.checks.length < (p.evidence?.length || 0) + (p.citations?.length || 0);
        return reply(
          'Checkpoint submitted. Acceptance is determined after the turn settles.' +
            (p.result === 'complete' && turn.proposal.taskResult === 'verified'
              ? ' Submitted for task verification only; final audit is separate.'
              : '') +
            (trimmed
              ? ' Superseded before-interaction snapshot omitted; only current evidence retained.'
              : ''),
          true,
        );
      } catch (e) {
        turn.corrections = (turn.corrections || 0) + 1;
        turn.correction =
          e.message +
          (turn.visual && /stale evidence|distinct current images|pixels/i.test(e.message)
            ? ' For a finished visual task omit evidence and citations; current visual receipts will be assembled. Do not copy IDs from previous reports.'
            : '');
        return reply(
          'Not accepted: ' + turn.correction + ' Correct the checkpoint without repeating finished work.',
          !!turn.cutout || turn.corrections >= 3,
        );
      }
    },
  };
}
