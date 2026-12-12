import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { hash, record } from './ledger.mjs';
import { trackingSource } from './scope.mjs';
import { localPath, executions, testRunner, invocation as scriptCall } from './execution.mjs';

// Content versions, not mtimes. Hash only regular workspace files used as evidence.
export function version(file, cwd = process.cwd()) {
  if (!localPath(file, cwd)) return null;
  let fd;
  try {
    const absolute = path.resolve(cwd, file);
    if (!localPath(fs.realpathSync(absolute), fs.realpathSync(cwd)) || !fs.statSync(absolute).isFile())
      return null;
    fd = fs.openSync(absolute, 'r');
    const h = createHash('sha256'),
      buf = Buffer.allocUnsafe(65536);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
    return h.digest('hex');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
export function current(r, cwd) {
  return Object.entries(r.versions || {}).every(([p, v]) => v && version(p, cwd) === v);
}
function versions(files, cwd) {
  return Object.fromEntries(
    [...new Set(files.filter(Boolean))].map((p) => [p, version(p, cwd)]).filter(([, v]) => v),
  );
}
const normalize = (v) => v.replace(/\r\n/g, '\n');
// Ranges count only when all lines, in the right positions, match a single on-disk image.
export function covers(reads, subject, cwd) {
  const matching = reads.filter((r) => r.name === 'read' && r.subject === subject && current(r, cwd));
  if (!matching.length) return false;
  if (!version(subject, cwd)) return matching.some((r) => r.fullRead && !r.versions?.[subject]);
  if (matching.some((r) => r.fullRead && r.image && r.versions?.[subject])) return true;
  const file = path.resolve(cwd || '.', subject);
  if (fs.statSync(file).size > 4 + 2 * matching.reduce((n, r) => n + Buffer.byteLength(r.body) + 1, 0))
    return false;
  const bytes = normalize(fs.readFileSync(file, 'utf8'));
  if (matching.some((r) => r.fullRead && normalize(r.body).replace(/\n$/, '') === bytes.replace(/\n$/, '')))
    return true;
  const lines = bytes.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const covered = new Set();
  for (const r of matching) {
    let i = (r.offset || 1) - 1;
    for (const line of normalize(r.body).split('\n')) {
      if (lines[i] !== line) break;
      covered.add(i++);
    }
  }
  return lines.length > 0 && covered.size === lines.length;
}
export function invocationId(name, input, url = '', runs = []) {
  return hash(JSON.stringify([name, input, url, runs]));
}
export function receipt(name, result, input = {}, cwd = process.cwd(), meta = {}) {
  if (
    (!/^(read|grep|ls|find|bash|powershell|mcp__chrome(?:_devtools)?__(?:take_snapshot|list_console_messages|wait_for)|mcp__.*(?:search|fetch|read|list|get).*)$/.test(
      name,
    ) &&
      !(meta.observed && name.startsWith('mcp__'))) ||
    result.isError ||
    (result.details?.exitCode != null && result.details.exitCode !== 0)
  )
    return null;
  const shell = ['bash', 'powershell'].includes(name),
    runs = shell ? (meta.runs ?? executions(input.command, cwd)) : [];
  const subject = name === 'read' ? localPath(input.path, cwd) : null;
  const artifact = subject || (name === 'grep' ? localPath(input.path, cwd) : null);
  const executed = !!runs.length || (shell && testRunner(input.command));
  const args = shell
    ? (meta.arguments ??
      scriptCall(input.command, cwd)
        ?.args.slice(1)
        .map((p) => localPath(p, cwd)) ??
      [])
    : [];
  const captured = versions([artifact, ...runs, ...args, ...(meta.files || [])], cwd);
  const inputFiles = args.filter((p) => p && Object.hasOwn(captured, p));
  const image = !!(subject && captured[subject] && result.content?.some((x) => x.type === 'image' && x.data));
  const label = image
    ? 'Image inspected; SHA-256 ' + captured[subject]
    : executed
      ? 'Command completed successfully'
      : null;
  const body =
    (result.content || [])
      .filter((x) => x.type === 'text')
      .map((x) => x.text)
      .join('\n') || label;
  if (!body) return null;
  const invocation = invocationId(name, input, meta.url || '', runs);
  const digest = hash(JSON.stringify([invocation, body, captured])).slice(0, 16);
  const fullRead =
    name === 'read' &&
    (input.offset ?? 1) === 1 &&
    input.limit == null &&
    !result.details?.truncation?.truncated;
  const kind = shell
    ? executed
      ? 'execution'
      : 'inspection'
    : meta.kind ||
      (/list_console_messages$/.test(name)
        ? 'console'
        : /take_snapshot$|wait_for$/.test(name)
          ? 'browser'
          : name);
  return {
    name,
    body,
    subject,
    artifact,
    fullRead,
    offset: input.offset ?? 1,
    runs,
    kind,
    digest,
    invocation,
    ...(image ? { image: true } : {}),
    versions: captured,
    ...(inputFiles.length ? { arguments: inputFiles } : {}),
    ...(meta.url ? { url: meta.url } : {}),
    ...(meta.page ? { page: meta.page, interacted: !!meta.interacted } : {}),
    ...(meta.observed ? { observed: true } : {}),
  };
}
export function proofOf(r, note, criterion) {
  return {
    tool: r.name,
    id: r.digest,
    note,
    kind: r.kind || r.name,
    versions: r.versions || {},
    ...(criterion ? { criterion } : {}),
    ...(r.invocation ? { invocation: r.invocation } : {}),
    ...(r.runs?.length ? { runs: r.runs } : {}),
    ...(r.arguments?.length ? { arguments: r.arguments } : {}),
    ...(r.artifact || r.subject ? { path: r.artifact || r.subject } : {}),
    ...(r.url ? { url: r.url } : {}),
    ...(r.page ? { page: r.page } : {}),
  };
}
export function resolveChecks(checks, receipts, cwd, native = false) {
  if (!Array.isArray(checks)) throw Error('checks must be an array');
  return checks.map((c, i) => {
    const hits = receipts.filter(
      (v) =>
        v.name === c?.tool &&
        (!c.id || c.id === v.digest) &&
        ((native && c.id === v.digest && c.match === undefined) ||
          (typeof c.match === 'string' && c.match.trim().length >= 3 && v.body.includes(c.match))) &&
        current(v, cwd),
    );
    if (!hits.length)
      throw Error(
        `checks[${i}] did not match a current successful inspection; use a fresh successful read after the LAST shell call/edit and cite its exact output. Valid receipts: ${
          receipts
            .slice(-12)
            .map((v) => v.name + ':' + v.digest)
            .join(', ') || 'none'
        }`,
      );
    if (new Set(hits.map((v) => v.digest)).size !== 1)
      throw Error(`checks[${i}] is ambiguous. Specify the receipt id for the intended source.`);
    return hits[0];
  });
}

// Conservative mechanical obligations. The model can declare additional typed
// criteria; it cannot replace an observable requirement with an easier one.
const filePattern = '[\\w./-]+\\.[A-Za-z][\\w-]{0,12}';
const words = (v) =>
  String(v)
    .toLowerCase()
    .match(/[\p{L}\d]{3,}/gu)
    ?.filter(
      (x) =>
        ![
          'the',
          'and',
          'for',
          'with',
          'that',
          'this',
          'from',
          'file',
          'task',
          'read',
          'test',
          'check',
          'verify',
          'inspect',
          'actual',
          'current',
          'result',
          'original',
          'request',
          'deliver',
          'implement',
          'create',
          'write',
          'requirement',
          'requirements',
          'behavior',
          'artifact',
          'specified',
          'requested',
          'working',
          'inspected',
          'output',
          'follow',
          'new',
          'existing',
          'application',
          'user',
          'must',
          'should',
          'into',
          'when',
          'after',
          'saved',
          'only',
          'using',
          'txt',
          'from',
        ].includes(x),
    ) || [];
function relevant(task, r) {
  const terms = new Set(words(task));
  return words((r.subject || '') + ' ' + r.body).some((x) => terms.has(x));
}
export function outputs(text, cwd) {
  const out = [];
  for (const clause of String(text).split(/[;\n]|(?<=[.!?])\s+/)) {
    if (/\b(?:not|never|avoid|unless|if|without|don't|optional(?:ly)?)\b/i.test(clause)) continue;
    for (const m of clause.matchAll(
      /\b(?:create|write|save|generate|deliver|update|edit|modify|produce|export|open|inspect|check|verify)\s+(?:(?:a|the|to|file|as|in)\s+){0,3}[`"']([^`"'\n]+\.[a-zA-Z][\w-]{0,12})[`"']/gi,
    )) {
      const p = localPath(m[1], cwd);
      if (p && /\s/.test(m[1])) out.push({ kind: 'file', path: p });
    }
    const verb = new RegExp(
      '(?:\\b(?:create|write|save|generate|deliver|update|edit|modify|produce|output|export|implement|open|inspect|check|verify)\\s+(?:(?:a|the|to|file|as|in)\\s+){0,3}|\\b(?:saved|output)\\s+)[`"\']?(' +
        filePattern +
        ')',
      'gi',
    );
    const literal = new RegExp(
      '(?:^|\\s)[`"\']?(' + filePattern + ')[`"\']?\\s+(?:must |should )?(?:contain|include)s?\\s+',
      'gi',
    );
    for (const re of [verb, literal])
      for (const m of clause.matchAll(re)) {
        const p = localPath(m[1], cwd);
        if (!p) continue;
        const tail = clause.slice(m.index + m[0].indexOf(m[1]) + m[1].length);
        const token = tail.match(
          /^[`"']?\s+(?:(?:must|should)\s+)?(?:contain(?:s|ing)?|include(?:s|ing)?|and find)\s+(?:[`"']([^`"']{1,180})[`"']|([\w-]+)\s*[.!?]?$)/i,
        );
        const contains = token?.[1] || token?.[2];
        if (!out.some((x) => x.path === p && x.contains === contains))
          out.push({ kind: 'file', path: p, ...(contains ? { contains } : {}) });
      }
  }
  return out;
}
export function criteriaFor(s, t, cwd) {
  const f = s.workflow,
    taskText = [t.outcome, t.requirement, t.acceptance].join('\n');
  const single = f.tasks.length === 1;
  const direct = outputs(taskText, cwd);
  const required = [...outputs(s.goal, cwd), ...(f.outputs || [])];
  const list = [
    ...direct,
    ...required.filter((x) => single || taskText.toLowerCase().includes(x.path.toLowerCase())),
    ...(t.criteria || []),
  ];
  const text = taskText + (single ? '\n' + s.goal : '');
  for (const x of s.requirements || [])
    if (single || taskText.toLowerCase().includes(x.path.toLowerCase()))
      list.push({ kind: x.kind === 'read' ? 'file' : 'run', path: x.path });
  if (
    /\b(?:fun to (?:play|watch)|enjoyable|beautiful|looks good|fun factor)\b/i.test(t.acceptance) &&
    !/(?:subjective|playtest|unverified|not verified|feedback)/i.test(t.acceptance)
  )
    list.push({ kind: 'subjective' });
  if (
    /\b(?:browser|in chrome|in firefox|in safari)\b/i.test(text) &&
    !/(?:browser[- ]free|without (?:a )?browser|no browser)/i.test(text)
  )
    list.push({ kind: 'browser' });
  if (
    /\b(?:clean console|no console errors|zero console errors|console (?:is )?(?:clean|empty))\b/i.test(text)
  )
    list.push({ kind: 'console' });
  if (/\b(?:xp|experience points?)\b.{0,40}\b(?:increas\w*|gain\w*|grow\w*|progress\w*)\b/i.test(text))
    list.push({ kind: 'increase' });
  if (
    /\b(?:reopen\w*|persist\w*|survives? (?:a )?reload|tests? (?:must )?pass|assertions? pass|runs? successfully|exits? (?:with )?(?:code )?0|regression suite)\b/i.test(
      t.acceptance,
    ) ||
    /\b(?:(?:offline|deterministic|integrated|mocked|simulated)\b[^.;\n]{0,60}\bfixture|fixture (?:starts?|observes?|demonstrates?|shows?|makes?|asserts?|exercises?)|run (?:the |an? )?[^.;\n]{0,85}\boffline|mocked (?:\w+ ){0,2}apis?|simulated[- ]clock soak)\b/i.test(
      t.acceptance,
    )
  )
    list.push({ kind: 'execution' });
  // A supporting record is not an input to a program. A named deliverable
  // (e.g. "Update GUIDE.md") still has the stricter full-file criterion.
  if (list.some((c) => c.kind === 'execution')) {
    for (const match of t.acceptance.matchAll(
      /\b(?:record|document|report|named|noted|listed|logged)\b[^;\n.!?]{0,140}\b(?:in|to)\s+[`"']?([\w./-]+\.(?:md|rst|adoc))\b/gi,
    )) {
      const p = localPath(match[1], cwd);
      if (p && !list.some((v) => v.path === p)) list.push({ kind: 'documentation', path: p });
    }
  }
  return [...new Map(list.map((x) => [JSON.stringify(x), x])).values()];
}
function requireCriterion(c, hits, all, cwd, task) {
  const fail = (msg) => {
    throw Error(`${task}: ${msg}`);
  };
  const matches = hits.filter(
    (v) => !c.path || v.subject === c.path || v.runs?.includes(c.path) || v.versions?.[c.path],
  );
  switch (c.kind) {
    case 'file': {
      if (!matches.some((v) => v.subject === c.path) || !covers(all, c.path, cwd) || !version(c.path, cwd))
        fail('Read and cite the complete current deliverable ' + c.path + '.');
      if (
        c.contains &&
        !all.some((v) => v.subject === c.path && !v.image && v.body.includes(c.contains) && current(v, cwd))
      )
        fail('Required text not observed in ' + c.path + '.');
      break;
    }
    case 'documentation':
      if (!matches.some((v) => v.name === 'read' && v.subject === c.path && v.versions?.[c.path]))
        fail('Cite the recorded evidence in ' + c.path + '.');
      break;
    case 'run':
      if (!matches.some((v) => v.runs?.includes(c.path) && v.versions?.[c.path]))
        fail('Still required: run ' + c.path + ' successfully and cite that execution.');
      break;
    case 'execution':
      if (!matches.some((v) => v.kind === 'execution' || (v.kind === 'browser' && v.interacted)))
        fail(
          'Behavior requires a successful direct test or observed browser interaction and resulting state, not a document.',
        );
      break;
    case 'browser':
      if (
        !matches.some(
          (v) =>
            v.kind === 'browser' &&
            v.page &&
            (!/\b(?:interact\w*|click\w*|play\w*|handoff|toggle\w*)\b/i.test(task) || v.interacted),
        )
      )
        fail('Inspect the browser result after the required interaction.');
      break;
    case 'console':
      if (
        !matches.some(
          (v) =>
            v.kind === 'console' &&
            v.page &&
            hits.some((x) => x.kind === 'browser' && x.page === v.page) &&
            /no (?:console )?messages|\b0 (?:console )?(?:messages|errors)|\[\s*\]/i.test(v.body),
        )
      )
        fail('Inspect console messages on the tested page; a screenshot is insufficient.');
      break;
    case 'increase': {
      // Use observation order, not report order; never compare two unrelated pages.
      const readings = new Map();
      for (const r of all) {
        if (!matches.includes(r) || !(['browser', 'execution'].includes(r.kind) || r.observed)) continue;
        const key = r.page ? 'page:' + r.page : r.invocation;
        if (!key) continue;
        if (!readings.has(key)) readings.set(key, []);
        for (const m of r.body.matchAll(/\b(?:xp|experience points?)\b["' :=]+([\d,]+)/gi))
          readings.get(key).push(Number(m[1].replaceAll(',', '')));
      }
      if (![...readings.values()].some((values) => values.length > 1 && values.at(-1) > values[0]))
        fail('Cite before and after XP measurements showing an actual increase.');
      break;
    }
    case 'source':
      if (!matches.some((v) => v.url && (!c.url || c.url === v.url)))
        fail('Cite an inspected source with its URL.');
      break;
    case 'subjective':
      fail(
        'Subjective quality requires human feedback. Separate the testable behavior from the unverified judgment; never claim a playtest you did not observe.',
      );
      break;
    default:
      fail('Unsupported criterion type.');
  }
}
function bindCriteria(criteria, hits) {
  return criteria.map((c) => {
    const supporting = hits.filter((r) => {
      if (c.path && r.subject !== c.path && !r.runs?.includes(c.path) && !r.versions?.[c.path]) return false;
      switch (c.kind) {
        case 'run':
          return r.runs?.includes(c.path) && r.versions?.[c.path];
        case 'file':
        case 'documentation':
          return r.subject === c.path;
        case 'execution':
          return r.kind === 'execution' || (r.kind === 'browser' && r.interacted);
        case 'source':
          return r.url && (!c.url || c.url === r.url);
        case 'increase':
          return ['execution', 'browser'].includes(r.kind) || r.observed;
        default:
          return r.kind === c.kind;
      }
    });
    return { ...c, receipts: [...new Set(supporting.map((r) => r.digest))] };
  });
}
export function verifyLegacy(s, hits, seen, cwd) {
  for (const c of outputs(s.goal, cwd)) requireCriterion(c, hits, seen, cwd, 'Final audit');
}
export function verifyTask(s, t, hits, seen, cwd) {
  const criteria = criteriaFor(s, t, cwd);
  const scope = [
    t.outcome,
    t.requirement,
    t.acceptance,
    ...(s.workflow.tasks.length === 1 ? [s.goal] : []),
  ].join(' ');
  for (const c of criteria) requireCriterion(c, hits, seen, cwd, t.id + ' ' + t.acceptance);
  if (
    criteria.some((c) => c.kind === 'execution') &&
    !hits.some(
      (r) =>
        (r.kind === 'browser' && r.interacted) ||
        (r.kind === 'execution' &&
          (relevant(scope, r) ||
            r.runs?.some(
              (p) =>
                criteria.some((c) => c.kind === 'run' && c.path === p) ||
                relevant(scope, { subject: p, body: '' }),
            ) ||
            [...(t.inputs || []), ...(t.touched || [])].some((p) => r.versions?.[localPath(p, cwd)]))),
    )
  )
    throw Error(
      'Link the successful behavior check to the task: identify the tested runtime, test script, or measured result.',
    );
  let bound = bindCriteria(criteria, hits);
  if (!criteria.length) {
    const supported = hits.filter(
      (v) =>
        (v.kind === 'execution' &&
          (relevant(scope, v) ||
            Object.keys(v.versions || {}).some(
              (p) =>
                t.inputs?.includes(p) || t.touched?.includes(p) || relevant(scope, { subject: p, body: '' }),
            ))) ||
        v.url ||
        v.page ||
        v.observed ||
        (v.name === 'read' &&
          v.subject &&
          covers(seen, v.subject, cwd) &&
          (t.touched?.includes(v.subject) || relevant(scope, v))),
    );
    if (!supported.length)
      throw Error(
        'Cite the actual outcome: inspect a relevant artifact, run a behavior check or cite an observed source. An unrelated inspection is insufficient.',
      );
    // Unstructured acceptance stays explicitly unstructured: identify the
    // exact obligation and supporting observations, not a fabricated test.
    bound = [
      {
        kind: 'outcome',
        acceptance: hash(t.acceptance),
        receipts: [...new Set(supported.map((v) => v.digest))],
      },
    ];
  }
  const inputs = (t.inputs || []).map((p) => localPath(p, cwd));
  const linked = versions(inputs, cwd);
  if (inputs.some((p) => !p || !linked[p]))
    throw Error('A declared task input is missing. Inspect its current version first.');
  if (hits.some((r) => r.kind === 'execution' && !Object.keys(r.versions || {}).length) && !inputs.length)
    throw Error(
      'Bind the test to the build: inspect relevant runtime files before the command or cite a direct test script.',
    );
  return { criteria: bound, linked };
}
export function verifyAudit(s, hits, seen, cwd, checks = []) {
  const f = s.workflow;
  if (!f.tasks.length || f.tasks.some((t) => t.state !== 'verified' || !t.proof?.length))
    throw Error('Only a fully verified board can pass the audit.');
  for (const c of [...outputs(s.goal, cwd), ...(f.outputs || [])])
    requireCriterion(c, hits, seen, cwd, 'Final audit');
  for (const t of f.tasks) {
    if (!t.verifiedCriteria?.length || t.proof.some((p) => !current(p, cwd) || (!p.versions && !p.url)))
      throw Error('Outdated or unbound evidence for ' + t.id);
    for (const c of t.verifiedCriteria) {
      if (c.receipts && (!c.receipts.length || c.receipts.some((id) => !t.proof.some((p) => p.id === id))))
        throw Error('Missing criterion receipt for ' + t.id);
      if (c.kind === 'file') requireCriterion(c, hits, seen, cwd, 'Final audit ' + t.id);
    }
    for (const p of t.proof.filter((p) => p.citation && version(p.path, cwd) !== p.citation)) {
      requireCriterion({ kind: 'file', path: p.path }, hits, seen, cwd, 'Final audit ' + t.id);
      if (
        !hits.some(
          (r, i) =>
            r.subject === p.path &&
            new RegExp('\\b' + t.id + '\\b').test(checks[i]?.note || '') &&
            relevant(t.acceptance + ' ' + t.outcome, { body: checks[i]?.match || '' }),
        )
      )
        throw Error(
          `Recheck ${t.id} in changed ${p.path}: cite its current passage and name ${t.id} in note, or reopen the task if missing.`,
        );
    }
    const behavioral = t.verifiedCriteria.some((c) => c.kind === 'execution');
    const sourceFiles = new Set(f.sources.map((x) => localPath(x.key, cwd)).filter(Boolean));
    const linked = t.proof.some(
      (p) =>
        !p.citation &&
        (!behavioral || p.kind === 'execution' || p.kind === 'browser') &&
        hits.some(
          (r) =>
            p.id === r.digest ||
            (p.url && p.url === r.url) ||
            (p.page && p.page === r.page && r.kind === 'browser') ||
            (p.path && p.path === r.subject && covers(seen, p.path, cwd)) ||
            (r.subject &&
              p.versions?.[r.subject] &&
              (!behavioral || !sourceFiles.has(r.subject)) &&
              covers(seen, r.subject, cwd)) ||
            (p.invocation && r.invocation === p.invocation && r.kind === 'execution'),
        ),
    );
    if (!linked)
      throw Error(
        `Final audit: cite a fresh inspection of ${t.id}'s result or tested inputs, not just its instructions. Reopen ${t.id} for implementation checks if needed.`,
      );
  }
}

export function reopenTasks(f, ids) {
  const dirty = new Set(ids);
  for (const id of ids)
    if (!f.tasks.some((t) => t.id === id)) throw Error('Cannot reopen unknown task ' + id);
  let size;
  do {
    size = dirty.size;
    for (const t of f.tasks) if (t.dependsOn.some((d) => dirty.has(d))) dirty.add(t.id);
  } while (size !== dirty.size);
  for (const t of f.tasks)
    if (dirty.has(t.id)) {
      if (t.state === 'verified') t.previous = { summary: t.summary, proof: t.proof };
      t.state = 'todo';
      t.proof = [];
      delete t.summary;
      delete t.blocker;
    }
  if (dirty.has(f.active)) f.active = null;
  f.stage = 'execute';
}
// Supplementary documentation is still evidence, but editing a shared report
// must not invalidate an independently measured result. Preserve its original
// hash for a focused final audit. Explicit inputs, arguments, source briefs,
// required outputs and standalone document tasks keep strict version checks.
export function classifyCitations(s, t, cwd, { legacy = false } = {}) {
  const proof = t.proof;
  if (!proof.some((p) => p.kind === 'execution' && p.runs?.some((x) => p.versions?.[x]))) return;
  const required = new Set(
    [
      ...(t.inputs || []),
      ...proof.flatMap((p) => [...(p.runs || []), ...(p.arguments || [])]),
      ...(t.verifiedCriteria || []).filter((c) => c.kind !== 'documentation').map((c) => c.path),
      ...(s.workflow.sources || []).filter((x) => !trackingSource(s, x)).map((x) => x.key),
      s.workflow.designFile,
      ...(s.requirements || []).map((x) => x.path),
      ...[...outputs(s.goal, cwd), ...(s.workflow.outputs || [])].map((x) => x.path),
    ]
      .map((p) => localPath(p, cwd))
      .filter(Boolean),
  );
  // An uncited file in a legacy invocation could have been a real argument.
  // New receipts track direct arguments separately from ambient inspections.
  const cited = new Set(proof.filter((p) => p.kind === 'read' && p.versions?.[p.path]).map((p) => p.path));
  const supplemental = (p) => (!legacy || cited.has(p)) && /\.(?:md|rst|adoc)$/i.test(p) && !required.has(p);
  for (const p of proof) {
    if (!p.versions) continue;
    if (p.kind === 'read' && supplemental(p.path) && p.versions[p.path]) p.citation = p.versions[p.path];
    if (p.kind === 'execution' || p.citation)
      p.versions = Object.fromEntries(Object.entries(p.versions).filter(([file]) => !supplemental(file)));
  }
}

// A pre-2.0 receipt ID was a digest of [tool, path, runs, exact text]. Only
// reconstruct a *named full read* by matching that digest against the current
// bytes and validating the file contract again. Never date-stamp old commands,
// anonymous reads, or unknown runtime inputs with today's hashes.
function restoreReads(s, t, criteria, cwd) {
  if (!criteria.length || criteria.some((c) => c.kind !== 'file') || t.inputs?.length) return false;
  const reads = [];
  for (const p of t.proof) {
    if (p.tool !== 'read' || !p.path || !criteria.some((c) => c.path === p.path)) return false;
    const digest = version(p.path, cwd);
    if (!digest) return false;
    let body;
    try {
      const file = path.resolve(cwd, p.path);
      if (fs.statSync(file).size > 1024 * 1024) return false;
      body = fs.readFileSync(file, 'utf8');
    } catch {
      return false;
    }
    if (hash(body) !== digest || hash(JSON.stringify(['read', p.path, [], body])).slice(0, 16) !== p.id)
      return false;
    reads.push({
      name: 'read',
      kind: 'read',
      subject: p.path,
      digest: p.id,
      body,
      fullRead: true,
      versions: { [p.path]: digest },
    });
  }
  try {
    const contract = verifyTask(s, t, reads, reads, cwd);
    t.verifiedCriteria = contract.criteria;
    t.proof = reads.map((r, i) => proofOf(r, t.proof[i].note, t.id));
    return true;
  } catch {
    return false;
  }
}

function restoreContract(s, t, cwd) {
  if (!t.proof?.length) return false;
  const criteria = criteriaFor(s, t, cwd);
  if (t.proof.some((p) => !p.versions)) return restoreReads(s, t, criteria, cwd);
  // 2.0 accepted some prose-only tasks without recording the mechanical
  // checks. Bind only what the persisted observations actually establish.
  // Do not infer browser interaction, literal content or measurement order.
  if (
    !criteria.some((c) => c.kind === 'execution') ||
    criteria.some((c) => !['execution', 'documentation', 'run'].includes(c.kind) || c.contains)
  )
    return false;
  const observed = t.proof
    .filter(
      (p) =>
        p.criterion === t.id &&
        p.invocation &&
        p.id &&
        ((p.kind === 'execution' && p.runs?.length && p.runs.every((x) => p.versions[x])) ||
          (p.kind === 'read' && p.path && p.versions[p.path])),
    )
    .map((p) => ({ ...p, subject: p.path, digest: p.id }));
  if (
    (t.inputs || []).some(
      (x) => !observed.some((p) => p.kind === 'execution' && p.versions[localPath(x, cwd)]),
    )
  )
    return false;
  const bound = bindCriteria(criteria, observed);
  if (bound.some((c) => !c.receipts.length)) return false;
  t.verifiedCriteria = bound;
  return true;
}
function migrateProofs(s, cwd) {
  const f = s.workflow,
    review = [],
    restored = [];
  const trackers = (f.sources || [])
    .filter((v) => trackingSource(s, v))
    .map((v) => localPath(v.key, cwd))
    .filter(Boolean);
  for (const t of f.tasks) {
    if (t.state !== 'verified') continue;
    if (t.verifiedCriteria?.length && t.proof?.length && t.proof.every((p) => p.versions)) {
      if (
        t.verifiedCriteria.some((c) => !c.receipts) ||
        t.proof.some((p) => trackers.includes(p.path) && !p.citation)
      )
        classifyCitations(s, t, cwd, { legacy: true });
      continue;
    }
    if (restoreContract(s, t, cwd)) {
      classifyCitations(s, t, cwd, { legacy: true });
      restored.push(t.id);
      continue;
    }
    // A missing identity is not a proven regression. Do not cascade a rebuild
    // through dependents. Gate them until their prerequisite is verified.
    t.previous = { summary: t.summary, proof: t.proof || [] };
    const missing = t.proof?.some((p) => p.path && !version(p.path, cwd));
    t.state = missing ? 'todo' : 'recheck';
    t.recheck = true;
    t.proof = [];
    delete t.summary;
    delete t.verifiedCriteria;
    review.push(t.id);
  }
  if (review.length || restored.length) record(s, 'evidence-migration', { restored, review });
  if (!review.length) return false;
  f.stage = 'execute';
  delete s.finalResult;
  s.next = 'Recheck existing results against current evidence, not a rebuild. Preserve previous work.';
  return true;
}
export function refreshEvidence(s, cwd, changed) {
  const f = s.workflow;
  if (!f || !['execute', 'audit'].includes(f.stage)) return false;
  const migrated = !changed && migrateProofs(s, cwd);
  const dirty = f.tasks
    .filter(
      (t) =>
        t.state === 'verified' &&
        t.proof?.some((p) =>
          changed
            ? (!p.citation && p.path === changed) || p.versions?.[changed] || p.runs?.includes(changed)
            : !current(p, cwd),
        ),
    )
    .map((t) => t.id);
  if (!dirty.length) return migrated;
  reopenTasks(f, dirty);
  delete s.finalResult;
  record(s, 'reopened', { tasks: dirty });
  s.next = 'Revalidate changed evidence for ' + dirty.join(', ') + ' and dependent tasks.';
  return true;
}
