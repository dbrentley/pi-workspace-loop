import { randomUUID } from 'node:crypto';
import {
  addRequirements,
  blocker,
  describe,
  inferRequirements,
  localPath,
  observe,
  unresolved,
} from './verification.mjs';
import { hash, record } from './ledger.mjs';
import { proofOf, readCoverage, resolveChecks, verifyLegacy } from './evidence.mjs';
export { hash, store } from './ledger.mjs';
export { receipt, proofOf } from './evidence.mjs';
export const coreVersion = '4.6.0';
const suspect =
  /(?:-----BEGIN .*PRIVATE KEY|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{8,}|\bBearer\s+\S+|(?:password|api[_-]?key|token|secret)\s*[:=]\s*\S+|:\/\/[^\s/]+:[^\s/]+@)/i;
class ReportError extends Error {}
export function clean(x, field = 'summary') {
  if (typeof x !== 'string' || !x.trim()) throw new ReportError(`${field} must be nonempty text`);
  if (suspect.test(x))
    throw new ReportError(`${field} looks like it contains a credential; omit the sensitive value`);
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(x))
    throw new ReportError(`${field} contains a control character; use plain text`);
  return x.trim();
}
// User-written goals are specifications, not compact model-generated status fields.
export function userText(x, label = 'goal') {
  const text = typeof x === 'string' ? x.trim() : '';
  if (!text) throw Error(`Missing ${label}. Type /loop start followed by what you want Pi to do.`);
  if (
    /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{8,}|\bBearer\s+[A-Za-z0-9._~+/-]{12,}|:\/\/[^\s/]+:[^\s/]+@/i.test(
      text,
    )
  )
    throw Error(
      `The ${label} appears to contain a credential. Remove the credential itself and retry; long prompts are supported.`,
    );
  return text;
}
export function start(goal, n = null, minutes = null, cwd = process.cwd(), webOnly = false) {
  if (
    (n !== null && (!Number.isInteger(n) || n < 1 || n > 40)) ||
    (minutes !== null && (!Number.isFinite(minutes) || minutes <= 0 || minutes > 120))
  )
    throw Error('Limits: 1–40 iterations, >0–120 minutes.');
  const s = {
    budgetVersion: 2,
    id: randomUUID(),
    goal: userText(goal),
    phase: 'active',
    scope: 'Requested goal only',
    criteria: 'Derive from request',
    plan: 'Inspect current state and plan',
    actions: [],
    evidence: [],
    next: 'Inspect current state; take one authorized step',
    i: 0,
    max: n,
    left: minutes === null ? null : Math.round(minutes * 60000),
    since: Date.now(),
    stalls: 0,
    reason: '',
    pid: process.pid,
  };
  if (!webOnly)
    addRequirements(
      s,
      inferRequirements(s.goal).filter((x) => localPath(x.path, cwd)),
      cwd,
    );
  record(s, 'goal', { version: 0, digest: hash(s.goal) });
  return s;
}
export const remaining = (s) =>
  s.left === null
    ? Infinity
    : Math.max(0, s.left - (s.phase === 'active' ? Math.max(0, Date.now() - s.since) : 0));
export function halt(s, phase, reason) {
  if (s.left !== null) s.left = remaining(s);
  Object.assign(s, { phase, reason, pid: 0 });
  record(s, phase === 'complete' && s.workflow && s.design ? 'design-ready' : phase, {
    reason: hash(reason),
  });
  return s;
}
export function reserve(s) {
  if (s.phase !== 'active') return false;
  if (!remaining(s) || (s.max !== null && s.i >= s.max)) {
    halt(s, 'paused', 'Budget exhausted');
    return false;
  }
  s.i++;
  return true;
}
export function resume(s) {
  if (s.phase === 'paused' && !s.budgetVersion) {
    s.max = null;
    s.left = null;
    s.budgetVersion = 2;
  }
  if (s.phase !== 'paused' || (s.left !== null && !s.left) || (s.max !== null && s.i >= s.max))
    throw Error('Only paused runs with budget can resume.');
  Object.assign(s, {
    phase: 'active',
    since: Date.now(),
    pid: process.pid,
    reason: '',
    stalls: 0,
    next:
      'Inspect the effects of the last step BEFORE retrying. ' +
      s.next.replace(/^(?:Inspect the effects of the last step BEFORE retrying\. )+/, '').slice(-250),
  });
  return s;
}
// Accept a report as one transaction. Tool observations have their own commit path.
export function finish(s, r, receipts, env = {}) {
  if (s.phase !== 'active') return;
  let progress = false;
  try {
    if (!['more', 'done', 'blocked'].includes(r?.state))
      throw new ReportError('expected JSON with state more, done, or blocked');
    const fields = {};
    for (const k of ['scope', 'criteria', 'plan', 'action', 'next']) fields[k] = clean(r[k], k);
    if ((r.state === 'done' || env.completing) && unresolved(s))
      throw new ReportError('Recovery is incomplete. Read the interrupted targets first.');
    const hits = resolveChecks(r.checks ?? [], receipts, env.cwd, env.native);
    if (r.state !== 'blocked' && !hits.length) throw new ReportError('no successful inspection cited');
    const evidence = hits.map((v, i) =>
      proofOf(v, clean(r.checks[i].note, `checks[${i}].note`), env.criterion),
    );
    const staged = { requirements: structuredClone(s.requirements || []) };
    if (r.requirements !== undefined) {
      if (!Array.isArray(r.requirements)) throw new ReportError('requirements must be an array');
      for (const item of r.requirements) {
        const p = clean(item?.path, 'requirement path');
        if (
          env.webOnly ||
          (s.workflow && !s.goal.includes(p) && !s.workflow.sources.some((v) => v.summary?.includes(p)))
        )
          throw new ReportError('A new obligation must name a requested path.');
        if (s.retiredRequirements?.some((v) => v.path === localPath(p, env.cwd) && v.kind === item.kind))
          throw new ReportError('This check was canceled by the operator.');
      }
      addRequirements(staged, r.requirements, env.cwd);
    }
    const advanced = observe(staged, receipts, env.cwd);
    if (!s.workflow && !s.design && r.state === 'done') verifyLegacy(s, hits, receipts, env.cwd);
    env.validate?.(hits, evidence, staged);
    const decision = r.state === 'blocked' ? blocker(s, r, fields, env) : null;
    const task = s.workflow?.active || 'goal',
      seen = (s.coverage ??= {});
    // New filenames and log timestamps are not progress. Count a baseline once,
    // newly satisfied obligations, changed deliverables and accepted milestones.
    const baseline = task + ':baseline';
    progress = env.verifiedTransition === true || (!seen[baseline] && !!hits.length);
    if (!env.completing && r.state === 'more' && env.partialProgress?.(hits)) progress = true;
    if (hits.length) seen[baseline] = true;
    // Re-observing an obligation after a shell call invalidated its fast
    // cache must not buy unlimited identical working checkpoints.
    if (advanced)
      for (const v of staged.requirements.filter((v) => v.proof)) {
        const key = task + ':requirement:' + v.id + ':' + hash(JSON.stringify(v.versions || {}));
        if (!seen[key]) progress = true;
        seen[key] = true;
      }
    // Monotonic coverage of an actual required version is progress even
    // across several short handoffs. Offset/receipt churn alone is not.
    if (!env.completing && r.state === 'more')
      for (const p of env.documents || []) {
        const read = hits.find((v) => v.subject === p && v.versions?.[p]);
        if (!read) continue;
        const key = task + ':lines:' + hash(p) + ':' + read.versions[p];
        const gap = readCoverage(receipts, p, env.cwd);
        const count = gap.complete ? Number.MAX_SAFE_INTEGER : gap.count || 0;
        if (count > (seen[key] || 0)) {
          seen[key] = count;
          progress = true;
        }
      }
    for (const p of env.targets || []) {
      const digest = hits.find((x) => x.versions?.[p])?.versions[p];
      if (digest && !seen[task + ':' + digest]) {
        seen[task + ':' + digest] = true;
        progress = true;
      }
    }
    Object.assign(s, {
      requirements: staged.requirements,
      scope: s.scope === 'Requested goal only' ? fields.scope : s.scope,
      criteria: s.criteria === 'Derive from request' ? fields.criteria : s.criteria,
      plan: fields.plan,
      next: fields.next,
      actions: [...s.actions, fields.action].slice(-8),
      evidence: [...s.evidence, ...evidence.filter((v) => !s.evidence.some((e) => e.id === v.id))].slice(-24),
    });
    record(s, 'report', {
      task,
      action: hash(fields.action),
      proof: evidence.map((e) => e.id),
      state: r.state,
    });
    env.accept?.(evidence);
    if (!remaining(s)) return halt(s, 'paused', 'Elapsed-time limit');
    if (decision) {
      if (decision.pause && env.deferBlock?.(decision.reason, decision.kind)) return;
      if (decision.pause) return halt(s, 'paused', decision.reason);
      s.next = decision.reason;
    } else {
      s.triage = null;
      if (r.state === 'done') {
        const pending = s.requirements.filter((v) => !v.proof);
        if (!pending.length) {
          s.finalResult = { summary: fields.action, proof: evidence };
          return halt(s, 'complete', 'Criteria checked: ' + fields.action);
        }
        s.next =
          'Still required: ' +
          pending.map((v) => v.kind + ' ' + v.path).join('; ') +
          '. Keep valid checks; verify what is missing.';
      }
    }
  } catch (error) {
    s.next =
      'Repair the report; do not redo finished work. ' + (error.message || 'invalid checkpoint report');
  }
  // A controller-imposed inspection cannot advance the original work.
  // Only the single repair dispatch is exempt, never the next work attempt.
  s.stalls = progress ? 0 : s.stalls + (env.repairOnly ? 0 : 1);
  if (s.stalls >= 4) halt(s, 'paused', 'Four attempts without verified progress. ' + s.next);
  else if (s.stalls >= 2)
    s.next =
      'Recovery: diagnose the failed check, try a different verification method or advance a different unmet criterion. Previous next step: ' +
      s.next.slice(-450);
  else if (!remaining(s) || (s.max !== null && s.i >= s.max))
    halt(s, 'paused', 'Budget exhausted; see pending step.');
}
// Tripwires, not a sandbox: keep Pi's existing tool permissions and approval hooks.
export function consequential(name, input = {}) {
  return (
    (['bash', 'powershell'].includes(name) &&
      /(?:\b(?:pkill|killall)\b|\bgit\s+push\b|\bnpm\s+publish\b|\bterraform\s+(?:apply|destroy)\b|\bkubectl\s+(?:apply|delete)\b|\brm\s+-[^\s]*r[^\s]*f|\bcurl\b[^\n]*(?:--data|--upload-file|-X\s*(?:POST|PUT|DELETE)))/i.test(
        input.command || '',
      )) ||
    (/^mcp__/.test(name) && /(?:__|_)(?:send|publish|deploy|purchase|delete)(?:_|$)/.test(name))
  );
}
// Operator UI only. Do not send these instructions to the agent as its work plan.
export function pauseNotice(s) {
  const reason = s.reason || '',
    j = s.pendingEffects,
    limit = s.budgetVersion && ((s.max != null && s.i >= s.max) || (s.left != null && s.left <= 0));
  const resume = '/loop resume' + (limit ? ' --until-done' : '');
  const brief = (text) =>
    String(text || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240);
  const card = (why, ...lines) =>
    [
      'paused: ' + why,
      ...lines,
      ...(limit ? ['Budget: resuming with --until-done removes your time and iteration limits.'] : []),
    ].join('\n');
  if (/^Controller could not close/.test(reason))
    return card(reason, 'Review the model’s tool errors in Pi, then retry with: ' + resume);
  if (/^No runnable tasks:.*Controller stopped/.test(reason))
    return card(
      brief(reason.slice('No runnable tasks: '.length)),
      'No permission change is needed. Inspect /loop history, then retry with: ' + resume,
    );
  if (reason.includes('Active workload identity missing:')) {
    const tasks = s.workflow?.tasks || [];
    const task = tasks.find(
      (t) =>
        t.state === 'blocked' &&
        t.identityGap?.revision === (s.goalVersion || 0) &&
        t.blocker?.startsWith('Active workload identity missing:') &&
        reason.includes(t.id + ' ('),
    );
    const optional =
      task?.operatorRevision &&
      /^T[1-9]\d*$/.test(task.id) &&
      task.outcome === s.goalAmendments?.[task.operatorRevision - 1] &&
      tasks.length > 1 &&
      !tasks.some((t) => t.dependsOn?.includes(task.id)) &&
      !task.dependsOn?.length &&
      !limit;
    return card(
      'Cannot rule out a duplicate.',
      brief(reason.slice(reason.indexOf('Active workload identity missing:'))),
      ...(task?.identityGap.detail ? [brief(task.identityGap.detail)] : []),
      ...(task?.blockedObservations?.length
        ? [task.id + ' inconclusive receipts: ' + task.blockedObservations.join(', ')]
        : []),
      'See /loop results for observations. When a read-only identity check is available, run: ' + resume,
      ...(optional
        ? [
            `Only to withdraw ${task.id} (not verified) and continue the remaining scope without changing the runner: /loop resume Cancel ${task.id}.`,
          ]
        : []),
    );
  }
  if (/^No runnable tasks:/.test(reason))
    return card(
      brief(reason.slice('No runnable tasks: '.length)),
      'Resolve this dependency first. Then run: ' + resume,
      'Other blockers and waiting tasks: /loop status',
    );
  if (/^Provider /.test(reason))
    return card(brief(reason), 'After correcting the provider or model, run: ' + resume);
  if (/^Storage failure/.test(reason))
    return card(
      'The checkpoint was not saved.',
      'Do now: fix the storage error before restarting Pi. Inspect any partial changes.',
      'Then check the saved state: /loop status',
    );
  if (j?.review && (s.design || s.keepOnResume || !j.signatures?.['path:' + j.review]))
    return card(
      'A file needs your decision: ' + brief(j.review),
      'The file was not overwritten. Restore the intended file or supply the missing source.',
      'Then run: ' + resume,
    );
  if (
    j?.opaque &&
    /^Read-only recovery:|^Interrupted action has unknown effects|^Recovery is incomplete/.test(reason)
  ) {
    const ops = (j.operations || []).filter((o) => o.result !== 'returned');
    const iterations = [...new Set(ops.map((o) => o.iteration).filter(Number.isInteger))];
    const where = iterations.length
      ? ' in iteration' + (iterations.length === 1 ? ' ' : 's ') + iterations.slice(-4).join(', ')
      : '';
    const subject = ops.length && ops.every((o) => o.tool === 'bash') ? 'shell commands' : 'tool calls';
    return card(
      'Interrupted ' + subject + where + '.',
      'Run: ' + resume,
      'Pi will inspect current state and set aside uncertain actions without replay or verification credit.',
    );
  }
  if (j?.paths?.length || j?.opaque)
    return card(
      'Interrupted work needs inspection.',
      'Do now: run ' + resume,
      'Pi will inspect before making changes. No manual acknowledgment is needed to start inspection.',
    );
  if (/^Consequential action/.test(reason))
    return card(
      'An action was blocked before it ran.',
      'Do now: review the blocked tool call. Decide how to proceed outside the loop; resuming does not authorize it.',
      'To continue without that action, type ' + resume + ' followed by your alternative.',
    );
  if (/^(Budget exhausted|Elapsed-time limit)/.test(reason) || limit)
    return card(
      'The run reached its limit.',
      'If you want it to continue without limits, run: /loop resume --until-done',
      'Otherwise leave it paused.',
    );
  if (/^(Four attempts|Workflow needs attention|Design verification stalled)/.test(reason))
    return card(
      'Pi could not verify the last step.',
      'Issue: ' +
        brief(
          reason.replace(
            /^(?:Workflow needs attention: |Four attempts without verified progress\. |Design verification stalled: )/,
            '',
          ),
        ),
      'Do now: run ' +
        resume +
        ' to retry from saved work. If you know what should change, add that instruction after the command.',
    );
  if (
    /^(Paused by user|Interrupted|Other input|Other Pi work|User or other extension|Session closed|Could not dispatch)/.test(
      reason,
    )
  )
    return card(brief(reason), 'When ready to continue, run: ' + resume);
  if (/^Missing file observed:/.test(reason))
    return card(
      'A required file is missing.',
      'Do now: supply or restore ' +
        brief(reason.replace(/^Missing file observed:\s*/, '').split('. ')[0]) +
        '.',
      'Then run: ' + resume,
    );
  return card(
    'Pi needs your input.',
    'Issue: ' + brief(reason || s.next),
    'Do now: type ' +
      resume +
      ' followed by your answer or the safe alternative you want Pi to use. Do not paste credentials.',
  );
}
export function status(s) {
  return s
    ? `${s.phase}: ${s.goal}${s.design ? (s.design.plan ? '\nPlan only: ' : '\nDesign only: ') + s.design.file + ' | ' + s.design.stage + (s.design.gap ? ' | last gap: ' + s.design.gap : '') : ''}${s.goalVersion ? '\nGoal revision: ' + s.goalVersion : ''}${s.quarantine ? '\nSet aside (not verified): ' + s.quarantine.finding : ''}${s.retry ? '\nProvider: ' + s.retry.kind + '; next retry ' + new Date(s.retry.at).toISOString() : ''}${!s.goalVersion && s.clarifications?.length ? '\nUser clarifications:\n' + s.clarifications.join('\n') : ''}\n${s.i}/${s.max ?? 'unlimited'} iterations; ${s.left === null ? 'no time limit' : Math.ceil(remaining(s) / 1000) + 's remaining'}\nScope: ${s.scope}\nCriteria: ${s.criteria}${s.requirements?.length ? '\nRequired checks: ' + describe(s) : ''}${s.pendingEffects && s.phase !== 'complete' ? '\nUnsettled effects: ' + [...s.pendingEffects.paths, ...(s.pendingEffects.opaque ? ['unknown target (inspect before replay)'] : [])].join(', ') : ''}${s.keptFiles?.length ? '\nPreserved on disk (not acceptance evidence): ' + s.keptFiles.join(', ') : ''}\nPlan: ${s.plan}\nLast checkpointed action: ${s.actions.at(-1) || 'none yet'}\nRecent observations (not task completion): ${
        s.evidence
          .slice(-4)
          .map((e) => e.note + ' [' + e.tool + ':' + e.id + ']')
          .join('; ') || 'no checks accepted yet (existing files may contain work)'
      }\nNext: ${s.next}${s.reason ? '\nReason: ' + s.reason : ''}`
    : 'No workspace loop.';
}
