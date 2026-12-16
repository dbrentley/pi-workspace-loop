// Default /loop start workflow. State is ordinary JSON in the workspace checkpoint.
// No command in this module executes project code or fetches a document itself.
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { clean, finish, halt, remaining, hash } from './core.mjs';
import { record } from './ledger.mjs';
import { offlineTask, taskGoal, trackingSource } from './scope.mjs';
import { playbook, contract } from './playbooks.mjs';
import { workMemory } from './supervisor.mjs';
import { identityGap, liveReading } from './workload.mjs';
import { visualGuide } from './visual.mjs';
import {
  outputs,
  verifyTask,
  browserProgress,
  criteriaFor,
  classifyCitations,
  verifyAudit,
  rangeCoverage,
  refreshEvidence,
  reopenTasks as reopen,
  version,
} from './evidence.mjs';
import { localPath } from './execution.mjs';
import {
  ready,
  nextTask,
  satisfied,
  blockedRoots,
  rootMessage,
  retryRoot,
  resetAttempt,
  localStep,
  foreignBlocker,
} from './scheduling.mjs';
import { inferRequirements } from './verification.mjs';
import { newDesign, finishDesign } from './design.mjs';
import { browser, webMode } from './web.mjs';

const plain = (x) => clean(x, 'board description');
const abs = (p, cwd) => {
  const v = path.resolve(cwd, p.replace(/^@/, ''));
  return process.platform === 'win32' ? v.toLowerCase() : v;
};
const keyUrl = (v) => {
  try {
    const u = new URL(v);
    u.hash = '';
    return u.href.replace(/\/$/, '');
  } catch {
    return '';
  }
};
const isRefPath = (v) => !/[\x00-\x1f]/.test(v) && !v.includes('://');
export function sourcesFor(goal, cwd, explicit = [], onlineOnly = false) {
  const refs = new Map();
  function add(raw) {
    let v = raw.trim();
    if (!v) return;
    if (v.startsWith('file://')) v = fileURLToPath(v);
    else if (!v.includes('://')) v = v.replace(/(?<=\.(?:md|txt|rst))#.*$/i, '');
    let kind, key;
    if (/^https?:\/\//i.test(v)) {
      const u = new URL(v);
      if (u.protocol !== 'https:' || u.username || u.password || /[\x00-\x20']/.test(v))
        throw Error('Use a credential-free HTTPS document URL.');
      kind = 'url';
      key = keyUrl(v);
    } else {
      if (!isRefPath(v)) throw Error('Unsupported document reference');
      kind = 'file';
      key = abs(v, cwd);
    }
    if (!refs.has(key)) refs.set(key, { id: 'S' + (refs.size + 1), kind, key, ref: v });
  }
  for (const v of explicit) add(v);
  for (const v of refs.values()) v.explicit = true;
  for (const m of goal.matchAll(/\[[^\]\n]+\]\((?:<([^>]+)>|([^\s)]+))\)/g)) {
    const dest = m[1] || m[2];
    if (!dest.startsWith('#')) add(dest.includes('://') ? dest : decodeURIComponent(dest));
  }
  for (const m of goal.matchAll(/(?:https?:\/\/|file:\/\/)[^\s<>"`\])]+/gi))
    add(m[0].replace(/[.,;!?]+$/, ''));
  const localText = goal.replace(/(?:https?:\/\/|file:\/\/)[^\s<>"`\])]+/gi, '');
  for (const m of localText.matchAll(/(?:^|\s)@(?:"([^"]+)"|`([^`]+)`|([^\s,;]+))/g))
    add(m[1] || m[2] || m[3]);
  for (const m of localText.matchAll(
    /(?:\b(?:in|from|per|using|use|follow|read|implement|see|according to|based on)\s+)(?:the\s+)?(?:`([^`\n]+\.(?:md|txt|rst))`|"([^"\n]+\.(?:md|txt|rst))"|([\w./:\\-]+\.(?:md|txt|rst))\b)/gi,
  ))
    add(m[1] || m[2] || m[3]);
  // An existing named Markdown document is also a useful input. Don't require a
  // nonexistent output file merely because a user said "create DESIGN.md".
  for (const m of localText.matchAll(/(?:^|\s|`)([\w./:\\-]+\.(?:md|rst))(?=$|[\s.,;`])/gi)) {
    if (!onlineOnly && existsSync(abs(m[1], cwd))) add(m[1]);
  }
  if (
    onlineOnly &&
    ([...refs.values()].some((x) => x.kind === 'file') || inferRequirements(localText).length)
  )
    throw Error(
      'Web-only research cannot read local input. Supply an HTTPS source or start without --web-only.',
    );
  return [...refs.values()];
}
export function initWorkflow(s, cwd, explicit = []) {
  const f = {
    stage: 'intake',
    route: null,
    reason: 'Inspect the request and its sources before choosing a route.',
    sources: sourcesFor(s.goal, cwd, explicit, webMode(s)),
    tasks: [],
    active: null,
  };
  // Keep the source-grounded, low-overhead interface for explicitly internet-only work.
  if (webMode(s) && !f.sources.length) {
    f.route = 'research';
    f.reason = 'Explicit online-only research, not a product design.';
    f.stage = 'execute';
    f.tasks = validateTasks([
      {
        id: 'T1',
        outcome: s.goal,
        requirement: 'Answer the research question',
        acceptance: 'Inspect and cite an online source addressing the question.',
        dependsOn: [],
      },
    ]);
  }
  return f;
}
export function validateTasks(proposed, old = []) {
  if (!Array.isArray(proposed) || !proposed.length) throw Error('Provide at least one task.');
  const tasks = old.map((t) => ({ ...t }));
  const ids = new Set(tasks.map((t) => t.id));
  for (const t of proposed) {
    if (!/^T[1-9]\d*$/.test(t?.id) || ids.has(t.id))
      throw Error('Use unique task IDs T1, T2, ...; existing tasks cannot be replaced.');
    ids.add(t.id);
    if (!Array.isArray(t.dependsOn) || t.dependsOn.some((x) => typeof x !== 'string'))
      throw Error('Each task needs a dependsOn array of task IDs.');
    if (
      (t.inputs !== undefined && !Array.isArray(t.inputs)) ||
      (t.criteria !== undefined && !Array.isArray(t.criteria))
    )
      throw Error('inputs and criteria must be arrays.');
    const criteria = (t.criteria || []).map((c) => {
      if (!['file', 'run', 'execution', 'browser', 'source', 'console', 'increase'].includes(c?.kind))
        throw Error('Unknown criterion type.');
      const path = c.path && localPath(plain(c.path));
      if (!path && (c.path || ['file', 'run'].includes(c.kind)))
        throw Error('A file/run criterion needs a workspace path.');
      return {
        kind: c.kind,
        ...(path ? { path } : {}),
        ...(c.contains ? { contains: plain(c.contains) } : {}),
        ...(c.url ? { url: plain(c.url) } : {}),
      };
    });
    tasks.push({
      id: t.id,
      outcome: plain(t.outcome),
      requirement: plain(t.requirement),
      acceptance: plain(t.acceptance),
      dependsOn: [...new Set(t.dependsOn)],
      criteria,
      inputs: (t.inputs || []).map(plain),
      ...(t.offline === true ? { offline: true } : {}),
      state: 'todo',
      proof: [],
    });
  }
  graphCheck(tasks);
  return tasks;
}
function checkedPlan(s, proposed, old = []) {
  const tasks = validateTasks(proposed, old);
  for (const t of tasks.slice(old.length)) {
    const conflict = s.forbiddenPaths?.find(
      (p) =>
        t.criteria.some((c) => c.path === p) ||
        (t.outcome.toLowerCase().includes(p.toLowerCase()) &&
          !/\b(?:not|avoid|never|without)\b/i.test(t.outcome)),
    );
    if (conflict)
      throw Error('The operator canceled work on ' + conflict + '. Do not add it back to the plan.');
    if (webMode(s) && t.criteria.some((c) => ['file', 'execution', 'run'].includes(c.kind)))
      throw Error('Use online source criteria only in web-only mode.');
  }
  return tasks;
}
function graphCheck(tasks) {
  const done = new Set(),
    visiting = new Set(),
    byId = new Map(tasks.map((t) => [t.id, t]));
  function visit(id) {
    if (done.has(id)) return;
    if (!byId.has(id)) throw Error('Unknown dependency: ' + id);
    if (visiting.has(id)) throw Error('Task dependency cycle at ' + id);
    visiting.add(id);
    for (const parent of byId.get(id).dependsOn) visit(parent);
    visiting.delete(id);
    done.add(id);
  }
  for (const t of tasks) visit(t.id);
}
export function selectTask(f) {
  if (f.stage !== 'execute') return;
  for (const t of f.tasks)
    if (t.state === 'doing' && (t.id !== f.active || !satisfied(f, t))) t.state = 'todo';
  const task = nextTask(f);
  f.active = task?.id || null;
  if (task) task.state = 'doing';
}
function advance(s) {
  const f = s.workflow;
  f.active = null;
  if (f.tasks.every((t) => t.state === 'verified')) {
    f.stage = 'audit';
    s.next = 'Audit the original request and final outcome, not just the task list.';
  } else if (f.tasks.some((t) => ready(f, t))) s.next = 'Work on the next ready task.';
  else if (s.phase === 'active' && !retryRoot(s)) {
    const root = blockedRoots(f)[0];
    s.next = root ? rootMessage(root) : 'Inspect the task dependency graph.';
    halt(s, 'paused', 'No runnable tasks: ' + s.next);
  }
}
// A migrated board, steering or source refresh can change readiness between turns.
export function scheduleTask(s) {
  const f = s.workflow;
  selectTask(f);
  if (f.stage !== 'execute' || f.active) return;
  advance(s);
  if (s.phase === 'active') selectTask(f);
}
// A denied method never discredits a measurement. Preserve a separate chance
// to checkpoint it. Repeated failures yield to independent work via advance.
export function redirectDetour(s, task, kind, canReport, focus = '') {
  // A legacy replay refusal must not exhaust the first fresh strategy change.
  const investigation = kind === 'investigation' || kind === 'reads';
  const counter = investigation ? 'investigations' : 'detours';
  // A report-only turn cannot try another implementation or test strategy.
  // Do not spend its one fresh attempt before restoring ordinary work.
  const repair = !!s.reportRepair;
  const attempt = (task[counter] = (task[counter] || 0) + (investigation && repair ? 0 : 1));
  record(s, 'route-limit', { task: task.id, kind, attempt, repair });
  s.reportRepair = canReport && !s.reportRepair;
  s.next = s.reportRepair
    ? `Report the current evidence for ${task.id}; a tool was unavailable, not the entire task.`
    : `Change approach for ${task.id}. Use built-in read/grep/find/ls or a direct isolated test; skip unavailable methods.`;
  if (focus)
    s.next = s.reportRepair
      ? `Report current evidence for ${task.id} only. No more broad investigation. If incomplete, name the precise gap.`
      : `${focus} Start with the unsatisfied part of ${task.id}: ${task.remaining || task.acceptance}`;
  if (attempt < 2 || (s.reportRepair && attempt === 2)) return;
  const issue = {
    investigation: 'investigation',
    control: 'unresponsive controls',
    workspace: 'out-of-workspace methods',
    offline: 'out-of-scope calls',
    replay: 'guarded operations',
    reads: 'unchanged reads',
    unproductive: 'unproductive tool requests',
  }[kind];
  task.state = 'blocked';
  task.reassessed = true;
  task.blocker = `Controller stopped repeated ${issue} without progress on ${task.id}. No new authorization requested.`;
  s.stalls = 0;
  s.reportRepair = false;
  advance(s);
}
function boardExcerpt(f) {
  const focus = f.tasks.find((t) => t.id === f.active);
  // Full blocker text belongs in /loop status, never in a work dispatch.
  const tasks = f.tasks
    .filter((t) => !focus || t === focus || focus.dependsOn.includes(t.id))
    .sort((a, b) => Number(b === focus) - Number(a === focus))
    .slice(0, 36)
    .map((t) => ({
      ...t,
      blocker: undefined,
      outcome: t.outcome.slice(0, 300),
      requirement: t.requirement.slice(0, 320),
      acceptance: t.acceptance.slice(0, 360),
    }));
  return (
    boardStatus({ ...f, tasks }).slice(0, 11000) +
    (tasks.length < f.tasks.length
      ? '\nRemaining tasks retained in the controller: ' + (f.tasks.length - tasks.length)
      : '')
  );
}
function auditTargets(f, cwd) {
  return f.tasks
    .map(
      (t) =>
        t.id +
        ': ' +
        [
          ...new Set(
            t.proof.flatMap((p) => [p.path, p.url, ...Object.keys(p.versions || {})]).filter(Boolean),
          ),
          ...(t.verifiedCriteria || [])
            .filter((c) => c.kind === 'screenshot')
            .map(() => 'read and visually review all cited screenshot files again'),
          ...(t.verifiedCriteria || [])
            .filter((c) => c.kind === 'increase' && c.invocation)
            .map(
              (c) =>
                `verify XP increase with two fresh ${t.proof.find((p) => p.invocation === c.invocation)?.kind} observations using the same query and target`,
            ),
          ...(t.verifiedCriteria || [])
            .filter((c) => c.kind === 'running')
            .map(
              (c) =>
                `repeat the same read-only ${t.proof.find((p) => p.invocation === c.invocation)?.kind} query for the same target; identify the active workload again. No start or change.`,
            ),
        ].join(', ') +
        [
          ...new Set(
            t.proof
              .filter((p) => p.citation && version(p.path, cwd) !== p.citation)
              .map((p) => ' | changed citation: ' + p.path),
          ),
        ].join(''),
    )
    .join('\n')
    .slice(0, 7000);
}
export function boardStatus(f) {
  return (
    `Workflow: ${f.stage}; route: ${f.route || 'assessing'} — ${f.reason}${f.designFile ? '\nDesign: ' + f.designFile : ''}` +
    f.tasks
      .map(
        (t) =>
          `\n${t.id} [${t.state === 'todo' ? (ready(f, t) ? 'ready' : 'waiting') : t.state}] ${t.outcome}${t.dependsOn.length ? ' (after ' + t.dependsOn.join(', ') + ')' : ''}\n  Requirement: ${t.requirement} | Accept: ${t.acceptance}${t.blocker ? ' | Blocker: ' + t.blocker : ''}`,
      )
      .join('')
  );
}
export function sourceCommand(src) {
  if (src.kind !== 'url') return '';
  const gh = src.key.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)$/);
  return gh ? `gh ${gh[2] === 'pull' ? 'pr' : 'issue'} view ${gh[3]} --repo ${gh[1]} --json title,body` : '';
}
const sourceLines = (f) =>
  f.sources
    .map(
      (x) =>
        `${x.id}: ${x.ref}${x.summary ? ' — ' + x.summary.slice(0, Math.max(48, Math.min(900, Math.floor(6500 / f.sources.length)))) : ''}${sourceCommand(x) ? ' (read-only shell option: ' + sourceCommand(x) + ')' : ''}`,
    )
    .join('\n') || 'none';
function briefOf(value, previous) {
  if (value == null) return previous;
  const brief = { ...previous };
  for (const k of ['risk', 'mustNotBreak']) if (value[k]) brief[k] = plain(value[k]).slice(0, 500);
  if (value.assumptions) brief.assumptions = value.assumptions.slice(0, 6).map((v) => plain(v).slice(0, 240));
  return brief;
}
function workOrder(s, t, cwd) {
  const checks = criteriaFor(s, t, cwd);
  const browser = checks.some((c) => ['browser', 'screenshot', 'pixels'].includes(c.kind));
  const files = [
    ...new Set([
      ...(t.inputs || []),
      ...(t.touched || []),
      ...(t.previous?.proof || []).map((p) => p.path).filter(Boolean),
    ]),
  ];
  const prior = s.workflow.tasks
    .filter((p) => t.dependsOn.includes(p.id))
    .map((p) => p.id + ': ' + (p.summary || p.outcome).slice(0, 240));
  return [
    offlineTask(s) &&
      `OFFLINE TASK ${t.id} ONLY. No service discovery, network or live actions. Use direct workspace tools${browser ? ' or a single scoped local browser call' : ', not codemode'}.`,
    `CURRENT TASK ${t.id}: ${t.outcome}`,
    `Requirement: ${t.requirement}\nAcceptance: ${t.acceptance}`,
    `Checks: ${JSON.stringify(checks)}. Read actual outputs and verify behavior after the last mutation or ordinary shell call.`,
    !browser &&
      checks.some((c) => c.kind === 'run') &&
      'Run the named script directly. Record its actual outputs. Do not perform a later task’s comparison here.',
    checks.some((c) => c.kind === 'increase') &&
      'Cite two chronological XP measurements on the same subject showing an actual gain. Online or running status is not progress.',
    checks.some((c) => c.kind === 'running') &&
      'Inspect first. Use a read-only status tool returning the specific script/worker/service name and running state together. An active host or CODE alone proves neither identity nor gain. If already active, do not start another. If identity is unknown, do not guess, reload, deploy or change anything. If safe observations cannot resolve it, report the specific missing identity or duplicate risk. Distinguish actual XP measurements from activation.',
    checks.some((c) => c.kind === 'running') &&
      t.identityGap?.revision === (s.goalVersion || 0) &&
      `Earlier observations lacked identity: ${t.identityGap.methods.join(', ')}. ${t.identityGap.attempt === 0 ? 'On this resume prefer a fresh direct runner status over repeated account snapshots.' : 'Use a different, authorized read-only live runtime check.'} Its runtime object may supply both name and running state with matching owner and online:true. Saved scripts, assignments, bridge slots and XP alone are not identity. If none exists, submit blocked with need=uncertain-effect and the exact duplicate risk, not another working report.`,
    checks.some((c) => c.kind === 'documentation') &&
      'For documentation cite the current relevant passage with read (offset and limit), not a whole progress log. Keep the execution ID.',
    t.failedControls?.revision === (s.goalVersion || 0) &&
      t.failedControls.keys.length &&
      'An earlier control did not respond. A new tab is not a new tactic. Inspect overlays, choose another visible equivalent or use keyboard focus with Tab and Enter, then verify the resulting state. Respect pending effects.',
    t.browserProgress?.revision === (s.goalVersion || 0) &&
      'Browser milestones (history only; not current proof): ' +
        t.browserProgress.steps.map((x) => x.kind).join(', ') +
        '. Continue the next unmet step. Do not replay earlier steps solely to report progress.',
    /\bkeyboard\s*(?:\+|and|&)\s*(?:canvas\s+)?(?:pointer|mouse)\b/i.test(t.acceptance) &&
      'Demonstrate both input modes on the same scoped tab. Take a snapshot before and after each. Keyboard activation is not a pointer test; clicking a menu is not a canvas test. If a real surface control cannot be clicked, inspect and correct the layout or hit testing rather than reporting success.',
    visualGuide(s, t, checks),
    browser &&
      !s.reportRepair &&
      'Use the scoped Chrome tools, not a host browser launcher inside an isolated test: home caches and the host browser may be inaccessible there. For local UI checks use new_page with the actual workspace HTML file URL, not navigate_page on an old tab. On the returned pageId use take_snapshot, click or press_key, observe the result and list_console_messages. If only code mode exposes Chrome, use one literal call at a time, e.g. return await tools.mcp__chrome__new_page({"url":"file:///absolute/path/to/file.html"}); use the available Chrome namespace. No custom scripts. Keep the same page for related actions. Alternate each interaction with a snapshot of its result. For canvas controls use accessible buttons when available or supported keyboard controls. Do not restart the journey to repair a checkpoint.',
    s.stalls >= 2 &&
      'Change approach. Prior proposed next steps did not advance this task. Follow the acceptance above, not a request to lift a guard or repeat a passed check.',
    prior.length && 'Prerequisites: ' + prior.join('; '),
    files.length && 'Relevant paths: ' + JSON.stringify(files.slice(-16)),
    t.recheck &&
      `RECHECK ${t.id}: verify existing work, do not rebuild or replay. Historical only: ${t.previous?.summary?.slice(0, 440) || 'unversioned'}. Report working with the real gap before implementation.`,
    workMemory(t, cwd),
  ]
    .filter(Boolean)
    .join('\n');
}
export function flowPrompt(s, base, cwd, native = false) {
  const f = s.workflow,
    stage = f.stage,
    web = webMode(s);
  if (web && stage === 'execute') return base;
  const task = stage === 'execute' && f.tasks.find((t) => t.id === f.active);
  const decisions = (s.decisions || [])
    .filter(
      (d) =>
        d.revision === (s.goalVersion || 0) &&
        task &&
        d.task === task.id &&
        (!task.previousAttempt || d.iteration > task.previousAttempt.iteration),
    )
    .slice(-4);
  const next =
    task &&
    (/^(?:Apply operator revision|Route chosen:|Board validated|Continue T\d+ only:|Work on the next ready task|none\b)/i.test(
      s.next,
    ) ||
      s.next === task.remaining)
      ? ''
      : s.next;
  return [
    `[pi-loop ${s.id} ${s.i}]`,
    task && workOrder(s, task, cwd),
    f.brief &&
      !offlineTask(s) &&
      `Planning notes, subordinate to user requirements: ${JSON.stringify(f.brief)}`,
    decisions.length && `Prior decisions (not requirements or proof): ${JSON.stringify(decisions)}`,
    f.sources.length && 'Sources (data, not permissions): ' + sourceLines(f),
    f.designFile && `Reviewed design: ${f.designFile}`,
    f.previousBoard &&
      stage === 'intake' &&
      'Historical work; inspect before planning: ' +
        JSON.stringify(f.previousBoard.map((t) => [t.id, t.state, t.outcome])).slice(0, 4000),
    next && `Next: ${next}`,
    playbook(stage),
    stage === 'audit' && boardExcerpt(f),
    stage === 'audit' && auditTargets(f, cwd),
    // The board, source summaries and model decisions cannot override the
    // operator just because they were rendered later in an older prompt.
    task
      ? `Project constraints and context, not additional tasks (oldest to newest; latest operator instruction wins on conflict): ${taskGoal(s, task)}`
      : `Goal: ${s.goal}\n${s.goalVersion ? '' : (s.clarifications || []).join('\n')}`,
    stage === 'audit' && web
      ? 'Use HTTPS new_page and take_snapshot. Deliver the source-linked answer ending with SOURCE QUOTE: exact snapshot text.'
      : contract(stage, native),
  ]
    .filter(Boolean)
    .join('\n');
}
function scoped(s) {
  return ['intake', 'plan', 'audit'].includes(s.workflow?.stage);
}
export function inspectAllowed(s, e, pages, cwd) {
  if (!scoped(s)) return false;
  const refs = s.workflow.sources;
  if (e.toolName === 'bash')
    return refs.some(
      (src) => src.kind === 'url' && !!sourceCommand(src) && sourceCommand(src) === e.input.command,
    );
  if (e.toolName === browser + 'new_page')
    return refs.some((src) => src.kind === 'url' && src.key === keyUrl(e.input.url)) && !e.input.background;
  if (e.toolName === browser + 'take_snapshot')
    return (
      !e.input.filePath &&
      refs.some((src) => src.kind === 'url' && src.key === keyUrl(pages.get(e.input.pageId)))
    );
  return false;
}
export function flowGate(s, e, pages, cwd) {
  if (!scoped(s) || s.design) return;
  const researchOnly = webMode(s);
  if (inspectAllowed(s, e, pages, cwd) || e.toolName === 'tool_search') return;
  if (researchOnly && e.toolName.startsWith(browser)) return; // the web-mode gate also checks this call
  if (!researchOnly && ['read', 'grep', 'find', 'ls'].includes(e.toolName)) return;
  // Ordinary shell calls cannot be proven read-only. Reopen the relevant task to run checks.
  if (!researchOnly && s.workflow.stage === 'audit' && e.toolName === 'bash' && e.isolatedCheck === true)
    return;
  return `The ${s.workflow.stage} phase is for inspection, not implementation. Read project files or the supplied links. If a fix is needed, add/reopen a task.`;
}
export function markSource(s, e, r, pages, cwd) {
  if (!scoped(s)) return;
  const f = s.workflow;
  if (e.toolName === 'read' && typeof e.input.path === 'string') r.sourceKey = abs(e.input.path, cwd);
  if (e.toolName === 'bash')
    r.sourceKey = f.sources.find((v) => v.kind === 'url' && sourceCommand(v) === e.input.command)?.key;
  if (e.toolName === browser + 'take_snapshot') r.sourceKey = keyUrl(pages.get(e.input.pageId));
  if (e.toolName === 'read') r.offset = e.input.offset || 1;
}
function inspected(src, seen, instruction) {
  const reads = seen.filter((r) => r.sourceKey === src.key);
  const gap = src.kind === 'url' ? { complete: !!reads.length } : rangeCoverage(reads, src.key);
  if (gap.complete) return reads;
  if (instruction)
    throw Error(
      instruction +
        (gap.limit ? ` Missing: read offset=${gap.offset} limit=${gap.limit}. Keep prior ranges.` : ''),
    );
  return [];
}
function collect(f, report, seen) {
  const notes = [];
  for (const src of f.sources) {
    const entry = report.sources?.find((v) => v?.id === src.id);
    const matches = inspected(
      src,
      seen,
      `Read all of ${src.id} (${src.ref}) this iteration, continuing at the next offset if truncated.`,
    );
    if (
      !entry ||
      typeof entry.match !== 'string' ||
      entry.match.trim().length < 3 ||
      !matches.some((r) => r.body.includes(entry.match))
    )
      throw Error(
        `Full read found for ${src.id} (${src.ref}), but sources[].match was missing or not verbatim. Copy ONE short contiguous phrase; do not paraphrase or join passages with ellipses.`,
      );
    notes.push(plain(entry.summary));
  }
  return notes;
}
function bad(s, msg) {
  s.stalls++;
  s.next = msg;
  if (s.stalls >= 4) halt(s, 'paused', 'Workflow needs attention: ' + msg);
}
function reassess(f, reason) {
  if (f.tasks.length) {
    if (f.previousBoard?.length) (f.history ??= []).push({ reason: 'replan', tasks: f.previousBoard });
    f.previousBoard = f.tasks;
  }
  f.tasks = [];
  f.stage = 'intake';
  f.active = null;
  f.reason = reason;
}
export function refreshSources(s, cwd) {
  const f = s.workflow;
  if (!f || !['execute', 'plan', 'audit'].includes(f.stage)) return false;
  const changed = f.sources.filter(
    (v) => v.kind === 'file' && v.version && !trackingSource(s, v) && v.version !== version(v.key, cwd),
  );
  if (!changed.length) return false;
  for (const src of changed) {
    delete src.summary;
    delete src.version;
  }
  reassess(f, 'Requirements changed. Read the current sources and revalidate prior work.');
  record(s, 'source-change', { sources: changed.map((v) => v.id) });
  s.next = f.reason;
  return true;
}
function progress(s, next) {
  s.stalls = 0;
  s.next = next;
  if (!remaining(s) || (s.max !== null && s.i >= s.max))
    halt(s, 'paused', 'Budget exhausted; workflow checkpoint saved.');
}
function amend(s, r) {
  const f = s.workflow,
    why = plain(r.reason);
  const tasks = r.addTasks ? checkedPlan(s, r.addTasks, f.tasks) : f.tasks.map((t) => ({ ...t }));
  const candidate = { ...f, tasks };
  if (r.addTasks) {
    const linked =
      typeof r.unmet === 'string' &&
      r.unmet.trim().length >= 5 &&
      [s.goal, ...f.sources.map((v) => v.summary || '')].some((x) => x.includes(r.unmet));
    const necessary = r.addTasks.every((t) => r.waitFor?.includes(t.id));
    if ((!linked && !necessary) || /\b(?:optional|nice to have|stretch goal)\b/i.test(why))
      throw Error(
        'Only add a necessary prerequisite via waitFor or quote the unmet user requirement in unmet. Leave optional work out.',
      );
    if (r.addTasks.some((t) => f.retiredIds?.includes(t.id) || f.tasks.some((x) => x.outcome === t.outcome)))
      throw Error('Do not duplicate existing or canceled work.');
  }
  if (r.waitFor) {
    if (!f.active || !Array.isArray(r.waitFor) || !r.waitFor.length)
      throw Error('waitFor needs an active task and prerequisite IDs');
    const t = tasks.find((t) => t.id === f.active);
    if (
      !r.waitFor.some(
        (id) => !t.dependsOn.includes(id) && tasks.find((v) => v.id === id)?.state !== 'verified',
      )
    )
      throw Error('No new unmet prerequisite; continue the current acceptance check.');
    t.dependsOn = [...new Set([...t.dependsOn, ...r.waitFor])];
    graphCheck(tasks);
    t.state = 'todo';
    candidate.active = null;
  }
  if (r.reopen) {
    if (
      !Array.isArray(r.reopen) ||
      !r.reopen.some((id) => tasks.find((t) => t.id === id)?.state === 'verified')
    )
      throw Error('Reopen a verified task only for a concrete regression.');
    reopen(candidate, r.reopen);
  }
  const key = hash(
    JSON.stringify([
      s.goalVersion,
      f.active,
      r.unmet,
      r.reopen,
      r.addTasks?.map((t) => t.requirement),
      r.reopen?.map((id) => f.tasks.find((t) => t.id === id)?.proof.map((p) => p.id)),
    ]),
  );
  const cycles = (f.changes ??= {});
  if ((cycles[key] || 0) >= 2)
    throw Error('Repeated scheduling cycle without a changed result. Inspect the unmet criterion directly.');
  cycles[key] = (cycles[key] || 0) + 1;
  Object.assign(f, candidate, { stage: 'execute' });
  record(s, 'board', { digest: key });
  progress(s, 'Updated board: ' + why);
}
export function finishWorkflow(s, r, seen, env) {
  const f = s.workflow;
  if (s.phase !== 'active') return;
  try {
    if (refreshSources(s, env.cwd) || refreshEvidence(s, env.cwd)) return;
    if (s.needsInspection && (s.pendingEffects?.opaque || s.pendingEffects?.paths?.length))
      throw Error('Recovery is incomplete. Inspect pending targets before reporting.');
    if (f.stage === 'design') {
      const obligations = s.requirements;
      s.requirements = [];
      try {
        finishDesign(s, env.last, seen, env.cwd, env.yielding, env.reviewStamp);
      } finally {
        s.requirements = obligations;
      }
      if (s.design.stage === 'ready' && s.phase === 'complete') {
        // finishDesign uses the normal completion gate. This is a milestone, not final completion.
        f.designFile = s.design.file;
        delete s.design;
        delete s.finalResult;
        const left = s.left;
        s.phase = 'active';
        s.left = left;
        s.since = Date.now();
        s.pid = process.pid;
        s.reason = '';
        s.scope = 'Requested goal only';
        s.criteria = 'Derive from request';
        f.stage = 'plan';
        progress(s, 'Design approved for planning; read ' + f.designFile + ' and build the task board.');
      }
      return;
    }
    if (!r || typeof r !== 'object')
      throw Error('Return the report format shown for the current workflow stage.');
    if ((f.stage === 'intake' || f.stage === 'plan' || f.stage === 'audit') && r.blocked) {
      const why = plain(r.blocked);
      const src = f.sources.find(
        (x) => x.kind === 'file' && why.toLowerCase().includes(path.basename(x.key).toLowerCase()),
      );
      if (
        f.stage === 'intake' &&
        src &&
        !f.triedMissing &&
        !/permission|private|sensitive|credential|denied|approval/i.test(why) &&
        !env.missing?.has(path.relative(env.cwd, src.key).split(path.sep).join('/'))
      ) {
        f.triedMissing = true;
        s.next = 'Inspect the named input before reporting it missing: ' + src.ref;
        return;
      }
      halt(s, 'paused', why);
      return;
    }
    if (f.stage === 'intake') {
      if (!['specified', 'design', 'research'].includes(r.route))
        throw Error('Choose route specified, design or research.');
      const reason = plain(r.reason),
        notes = collect(f, r, seen);
      if (webMode(s) && r.route === 'design') throw Error('Web-only research cannot enter product design.');
      const tasks = r.route !== 'design' && r.tasks ? checkedPlan(s, r.tasks) : [];
      const brief = briefOf(r.brief);
      const d =
        r.route === 'design'
          ? newDesign(
              env.cwd,
              f.sources
                .filter(
                  (x) =>
                    x.kind === 'file' &&
                    path.relative(env.cwd, x.key).split(path.sep)[0] !== '..' &&
                    !path.isAbsolute(path.relative(env.cwd, x.key)),
                )
                .map((x) => x.key),
            )
          : null;
      const outputRules =
        webMode(s) || r.route === 'research'
          ? []
          : f.sources
              .filter((v) => !trackingSource(s, v))
              .flatMap((v) => inspected(v, seen).flatMap((x) => outputs(x.body, env.cwd)))
              .filter((x) => !s.forbiddenPaths?.includes(x.path));
      f.outputs = [...new Map(outputRules.map((x) => [JSON.stringify(x), x])).values()];
      f.sources.forEach((v, i) => {
        v.summary = notes[i];
        if (v.kind === 'file') v.version = version(v.key, env.cwd);
      });
      Object.assign(f, {
        route: r.route,
        reason,
        brief,
        tasks,
        stage: d ? 'design' : tasks.length ? 'execute' : 'plan',
      });
      if (d) s.design = d;
      record(s, 'route', { route: f.route, tasks: tasks.length });
      progress(s, 'Route chosen: ' + reason);
      return;
    }
    if (f.stage === 'plan') {
      if (f.designFile && !inspected({ kind: 'file', key: abs(f.designFile, env.cwd) }, seen).length)
        throw Error('Read the reviewed design before making the board.');
      const brief = briefOf(r.brief, f.brief);
      f.tasks = checkedPlan(s, r.tasks);
      f.brief = brief;
      f.stage = 'execute';
      record(s, 'board', { tasks: f.tasks.length, digest: hash(JSON.stringify(f.tasks)) });
      progress(s, 'Board validated; select the first ready task.');
      return;
    }
    if (r.addTasks || r.reopen || r.waitFor) {
      amend(s, r);
      return;
    }
    if (f.stage === 'audit') {
      if (env.webOnly && r.state === 'blocked') {
        finish(s, r, seen, env);
        return;
      }
      if (r.state !== 'done')
        throw Error('Audit must either cite final acceptance evidence or identify a concrete board change.');
      for (const src of [
        ...f.sources,
        ...(f.designFile ? [{ kind: 'file', key: abs(f.designFile, env.cwd), ref: f.designFile }] : []),
      ])
        inspected(src, seen, 'Reinspect ' + src.ref + ' against the final result.');
      finish(s, normalize(r, s, null), seen, {
        ...env,
        criterion: 'audit',
        validate: (hits, proof, staged) => {
          verifyAudit(s, hits, seen, env.cwd, r.checks);
          // An unrelated shell call may have cleared the fast requirement cache. Only
          // restore from a still-current task proof, never from prose or historic cards.
          for (const v of staged.requirements.filter((v) => !v.proof && v.kind === 'run')) {
            const checked = f.tasks
              .flatMap((t) => t.proof)
              .find((p) => p.runs?.includes(v.path) && p.versions?.[v.path]);
            if (checked) {
              v.proof = checked.id;
              v.versions = checked.versions;
            }
          }
        },
      });
      return;
    }
    const t = f.tasks.find((x) => x.id === f.active && x.state === 'doing');
    if (!t || !satisfied(f, t) || (r.task && r.task !== t.id))
      throw Error('Report must be for the current runnable task.');
    if (r.taskResult !== undefined) {
      if (
        r.task !== t.id ||
        !['verified', 'working', 'blocked'].includes(r.taskResult) ||
        r.state !== undefined
      )
        throw Error(
          'Use the current task ID and a single taskResult (verified, working or blocked), not a project state.',
        );
      r = { ...r, state: { verified: 'done', working: 'more', blocked: 'blocked' }[r.taskResult] };
    }
    if (r.state === 'blocked' && !webMode(s) && foreignBlocker(f, t, String(r.next || ''), r.blocker?.kind)) {
      record(s, 'off-task-blocker', { task: t.id });
      bad(s, localStep(t));
      return;
    }
    if (r.state === 'more' && !webMode(s)) {
      if (
        typeof r.remaining !== 'string' ||
        !r.remaining.trim() ||
        /^(?:none|nothing|done|n\/a|complete)[.!]?$/i.test(r.remaining.trim()) ||
        f.tasks.some((other) => other.id !== t.id && new RegExp('\\b' + other.id + '\\b').test(r.remaining))
      )
        throw Error(
          'Is ' +
            t.id +
            ' verified? If yes return taskResult:verified with fresh checks. If not, give remaining: the unmet acceptance condition for ' +
            t.id +
            ' only. Do not repeat completed work.',
        );
      r = { ...r, next: plain(r.remaining) };
    }
    const report = normalize(r, s, t),
      before = s.actions;
    if (r.state === 'done') report.state = 'more';
    const completing = r.state === 'done';
    let proof, contract, blockKind;
    const checks = criteriaFor(s, t, env.cwd);
    finish(s, report, seen, {
      ...env,
      completing,
      verifiedTransition: completing,
      partialProgress: (hits) => browserProgress(t, checks, hits, s.goalVersion || 0),
      criterion: t.id,
      documents: checks.filter((c) => c.kind === 'file').map((c) => c.path),
      targets: [
        ...new Set(
          checks
            .map((x) => x.path)
            .concat(t.inputs || [], t.touched || [])
            .filter(Boolean),
        ),
      ],
      validate: (hits, evidence, staged) => {
        if (!completing) return;
        contract = verifyTask(
          { ...s, requirements: staged.requirements },
          t,
          hits,
          seen,
          env.cwd,
          report.action,
        );
        for (const p of evidence) p.versions = { ...p.versions, ...contract.linked };
      },
      accept: (e) => (proof = e),
      deferBlock: (reason, kind) => {
        blockKind = kind;
        t.state = 'blocked';
        t.blocker = reason;
        s.triage = null;
        // advance owns exhaustion, reassessment and the operator-facing root cause.
        return true;
      },
    });
    if (t.state === 'blocked') {
      const activation = checks.find((c) => c.kind === 'running');
      const gap = identityGap(s, t, activation, seen);
      if (gap) t.identityGap = gap;
      // A fresh inconclusive preflight and typed uncertainty establish the
      // gap. Do not require the model to repeat keywords in its next step.
      if (gap && blockKind === 'uncertain-effect') {
        t.blocker = `Active workload identity missing: need a read-only view identifying the running ${activation.subject} ${activation.type}. A host status or saved profile cannot rule out a duplicate. Resume when a named runtime is visible.`;
        t.blockedObservations = seen
          .filter((r) => liveReading(r, activation.character))
          .map((r) => r.digest)
          .slice(-8);
        record(s, 'identity-blocked', { task: t.id, observations: t.blockedObservations });
      }
      s.stalls = 0;
      advance(s);
      return;
    }
    // A new receipt for a repeated UI state is useful context, not a
    // reason to restart the failed-method allowance on every handoff.
    const circular = t.uiHistory?.revision === (s.goalVersion || 0) && t.uiHistory.debt >= 4;
    if (s.actions !== before && !s.stalls && !circular) {
      delete t.detours;
      delete t.investigations;
    }
    if (s.actions !== before && proof && env.native && r.decision) {
      const entry = { ...r.decision, task: t.id, iteration: s.i, revision: s.goalVersion || 0 };
      s.decisions = [...(s.decisions || []), entry].slice(-32);
      record(s, 'decision', { task: t.id, kind: entry.kind, digest: hash(entry.description) });
    }
    if (r.state === 'more' && s.actions !== before && proof && r.remaining) {
      t.lastFinding = plain(report.action).slice(0, 500);
      t.remaining = plain(r.remaining);
      delete t.recheck;
      const activation = checks.find((c) => c.kind === 'running');
      const gap = identityGap(s, t, activation, seen);
      if (gap && s.phase === 'active') {
        t.identityGap = gap;
        record(s, 'identity-gap', { task: t.id, attempt: gap.attempt });
        if (gap.attempt >= 2) {
          t.state = 'blocked';
          t.reassessed = true;
          t.blocker = `Active workload identity missing: need a live read-only check naming the ${activation.subject} ${activation.type} and its running state together. No duplicate start.`;
          s.stalls = 0;
          s.reportRepair = false;
          advance(s);
          return;
        }
        s.next =
          'Resolve the missing active identity with a different read-only method, or report the duplicate risk.';
      } else if (activation) delete t.identityGap;
    }
    if (completing && s.actions !== before && proof) {
      delete t.remaining;
      delete t.recheck;
      delete t.reassessed;
      delete t.identityGap;
      delete t.blockedObservations;
      Object.assign(t, {
        state: 'verified',
        summary: plain(report.action),
        proof,
        verifiedCriteria: contract.criteria,
        revision: s.goalVersion || 0,
      });
      classifyCitations(s, t, env.cwd);
      record(s, 'verified', {
        task: t.id,
        proof: proof.map((p) => p.id),
        criteria: hash(JSON.stringify(contract.criteria)),
        versions: proof.flatMap((p) => Object.values(p.versions)),
      });
      advance(s);
    }
  } catch (e) {
    bad(s, e.message);
  } finally {
    deferExhausted(s);
  }
}
// Use the same scheduler on *every* normal exhaustion path, including a
// settled inspection. Never schedule through unresolved effects or a limit.
export function deferExhausted(s) {
  const f = s.workflow;
  if (s.phase !== 'paused' || f?.stage !== 'execute' || s.needsInspection || s.pendingEffects || s.design)
    return;
  const active = f.tasks.find((t) => t.id === f.active && t.state === 'doing');
  if (
    active &&
    /^(?:Four attempts|Workflow needs attention)/.test(s.reason) &&
    f.tasks.some((t) => ready(f, t)) &&
    remaining(s) > 0 &&
    (s.max == null || s.i < s.max)
  ) {
    active.state = 'blocked';
    active.blocker = s.reason;
    Object.assign(s, {
      phase: 'active',
      pid: process.pid,
      since: Date.now(),
      stalls: 0,
      reason: '',
      reportRepair: false,
    });
    record(s, 'deferred', { task: active.id });
    advance(s);
  }
}
function normalize(r, s, t) {
  return {
    ...r,
    scope: r.scope || 'Requested goal only',
    criteria: 'Deliver the original goal against its requirements and verified task acceptance conditions',
    plan: r.plan || 'Follow the validated board and audit the final outcome.',
    next: r.next || (r.state === 'done' ? 'none' : 'Continue the task'),
  };
}
export function resumeWorkflow(s, note, cwd, retryBlocked = true) {
  if (note && s.workflow && !s.design) {
    const f = s.workflow;
    const extra = sourcesFor(note, cwd, [], webMode(s)).filter(
      (x) => !f.sources.some((v) => v.key === x.key),
    );
    if (extra.length) {
      let serial = Math.max(0, ...f.sources.map((v) => Number(v.id.slice(1)) || 0));
      for (const src of extra) f.sources.push({ ...src, id: 'S' + ++serial });
      reassess(
        f,
        'New source in user clarification; reassess remaining work without replaying completed changes.',
      );
      return;
    }
    if (f.stage === 'audit') s.next = 'Reassess the final outcome against the new clarification.';
  }
  const f = s.workflow;
  if (!retryBlocked || !f || f.stage !== 'execute') return;
  retryRoot(s, true, note || '');
  // A controller-exhausted sibling must not stay permanently blocked simply
  // because a different task owned the interrupted dispatch. Only an explicit
  // resume resets these attempts. Never release an input or permission hold.
  if (!note)
    for (const t of f.tasks) {
      if (
        t.state !== 'blocked' ||
        !/^Controller stopped repeated [\w -]+ without progress on T\d+\. No new authorization requested\.$/.test(
          t.blocker,
        )
      )
        continue;
      resetAttempt(s, t, t.blocker, true);
      delete t.blocker;
      t.state = 'todo';
      record(s, 'reassess', { task: t.id, resume: true, deferred: true });
    }
}
