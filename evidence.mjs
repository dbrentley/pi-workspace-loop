import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { hash, record } from './ledger.mjs';
import { trackingSource } from './scope.mjs';
import {
  workload,
  boundWorkload,
  witness,
  telemetry,
  needsProgress,
  progressTarget,
  liveReading,
  progressClaim,
  unsupportedStatus,
  boundProgress,
  cited,
} from './workload.mjs';
import { localPath, executions, testRunner, invocation as scriptCall } from './execution.mjs';
import { pixelRows, visualChecks } from './visual.mjs';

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
  if (r.patterns?.length) {
    const batch = scriptCall('node --test ' + r.patterns.join(' '), cwd);
    if (!batch?.runs.every((p) => r.runs?.includes(p) && r.versions?.[p])) return false;
  }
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
  return readCoverage(reads, subject, cwd).complete;
}
// The same comparison supplies both the acceptance decision and the next missing
// range. A tool's requested limit and Pi's truncation notice aren't proof of lines.
export function readCoverage(reads, subject, cwd, onRange) {
  const matching = reads.filter((r) => r.name === 'read' && r.subject === subject && current(r, cwd));
  const none = { complete: false, offset: 1, count: 0 };
  if (!matching.length) return none;
  if (!version(subject, cwd))
    return matching.some((r) => r.fullRead && !r.versions?.[subject]) ? { complete: true } : none;
  if (matching.some((r) => r.fullRead && r.image && r.versions?.[subject])) return { complete: true };
  return rangeCoverage(matching, path.resolve(cwd || '.', subject), onRange);
}
// Shared by task outputs and exact source-key matches at intake and audit.
// A later read of a different path cannot fill a gap in this document.
export function rangeCoverage(matching, file, onRange) {
  if (!matching.length) return { complete: false, count: 0 };
  const size = fs.statSync(file).size;
  if (size > 8388608 && size > 4 + 2 * matching.reduce((n, r) => n + Buffer.byteLength(r.body) + 1, 0))
    return { complete: false };
  return textCoverage(matching, normalize(fs.readFileSync(file, 'utf8')), onRange);
}
export function textCoverage(matching, bytes, onRange) {
  if (matching.some((r) => r.fullRead && normalize(r.body).replace(/\n$/, '') === bytes.replace(/\n$/, '')))
    return { complete: true };
  const lines = bytes.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const covered = new Set();
  for (const r of matching) {
    const start = r.offset || 1;
    let i = start - 1;
    for (const line of normalize(r.body).split('\n').slice(0, r.outputLines)) {
      if (lines[i] !== line) break;
      covered.add(i++);
    }
    if (i >= start) onRange?.(start, i);
  }
  if (!lines.length) return { complete: false, count: 0 };
  if (covered.size === lines.length) return { complete: true, count: lines.length };
  let first = 0;
  while (covered.has(first)) first++;
  let end = first + 1;
  while (end < lines.length && !covered.has(end)) end++;
  return { complete: false, count: covered.size, offset: first + 1, limit: end - first };
}
export function invocationId(name, input, url = '', runs = []) {
  return hash(JSON.stringify([name, input, url, runs]));
}
export function receipt(name, result, input = {}, cwd = process.cwd(), meta = {}) {
  if (
    (!/^(read|grep|ls|find|bash|powershell|mcp__chrome(?:_devtools)?__(?:take_snapshot|list_console_messages|wait_for)|mcp__.*(?:search|fetch|read|list|get).*)$/.test(
      name,
    ) &&
      !meta.pixels &&
      !(meta.observed && name.startsWith('mcp__'))) ||
    result.isError ||
    (result.details?.exitCode != null && result.details.exitCode !== 0)
  )
    return null;
  const shell = ['bash', 'powershell'].includes(name),
    script = shell && (meta.script ?? scriptCall(input.command, cwd)),
    runs = shell ? (meta.runs ?? script?.runs ?? executions(input.command, cwd)) : [];
  const subject = name === 'read' ? localPath(input.path, cwd) : null;
  const artifact = subject || (name === 'grep' ? localPath(input.path, cwd) : null);
  const executed = !!runs.length || (shell && testRunner(input.command));
  const patterns = script?.patterns;
  const args = shell ? (meta.arguments ?? script?.args.slice(1).map((p) => localPath(p, cwd)) ?? []) : [];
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
    ...(patterns?.length ? { patterns } : {}),
    ...(name === 'read' && (input.limit != null || result.details?.truncation?.outputLines != null)
      ? {
          outputLines: Math.min(input.limit ?? Infinity, result.details?.truncation?.outputLines ?? Infinity),
        }
      : {}),
    ...(meta.isolated && executed ? { isolated: true } : {}),
    runs,
    kind,
    digest,
    invocation,
    ...(image ? { image: true, ...(meta.capture ? { capture: true } : {}) } : {}),
    ...(meta.pixels ? { kind: 'pixels', rows: pixelRows(body) } : {}),
    versions: captured,
    ...(inputFiles.length ? { arguments: inputFiles } : {}),
    ...(meta.url ? { url: meta.url } : {}),
    ...(meta.page ? { page: meta.page, interacted: !!meta.interacted } : {}),
    ...(meta.filtered ? { filtered: meta.filtered } : {}),
    ...(meta.observed ? { observed: true, telemetry: telemetry(body, input, name) } : {}),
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
    ...(r.patterns?.length ? { patterns: r.patterns } : {}),
    ...(r.arguments?.length ? { arguments: r.arguments } : {}),
    ...(r.artifact || r.subject ? { path: r.artifact || r.subject } : {}),
    ...(r.url ? { url: r.url } : {}),
    ...(r.page ? { page: r.page } : {}),
    ...(r.browserFile ? { browserFile: r.browserFile, interacted: !!r.interacted } : {}),
    ...(r.modes?.length && r.session ? { modes: r.modes, session: r.session } : {}),
    ...(r.capture ? { capture: true } : {}),
    ...(r.rows ? { rows: r.rows } : {}),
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
export function relevant(task, r) {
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
// Recognize an affirmative invocation, not a script mentioned as a source,
// an optional example, or a string printed by another command.
function requiredScripts(acceptance, cwd) {
  const runs = [];
  for (const clause of String(acceptance).split(/[;\n]|(?<=[.!?])\s+/)) {
    if (
      /\b(?:not|never|avoid|unless|if|without|don't|either|or|optional(?:ly)?|example|e\.g)\b/i.test(clause)
    )
      continue;
    const match = clause
      .trim()
      .match(
        /^(?:(?:must |please )?(run|execute)\s+)?`?((?:node|python3?|ruby|php|bash|sh|bun|deno run)\s+[\w./-]+\.[\w-]+)`?(?=\s|[,.:!]|$)(.*)$/i,
      );
    if (
      !match ||
      (!match[1] &&
        !/^\s+(?:must |should )?(?:prints?|reports?|outputs?|passes|pass|succeeds?|exits?)\b/i.test(match[3]))
    )
      continue;
    const script = scriptCall(match[2], cwd);
    if (script) runs.push({ kind: 'run', path: script.runs[0] });
  }
  return runs;
}
// Only a task-local update to a maintained progress record alongside a
// behavior check can use a passage. Explicit outputs, inputs and briefs win.
function trackerUpdates(s, t, cwd, list, required) {
  const pinned = new Set(
    [
      ...required,
      ...outputs(t.outcome + '\n' + t.requirement, cwd),
      ...(t.criteria || []),
      ...(s.requirements || []),
    ].map((c) => c.path),
  );
  for (const p of t.inputs || []) pinned.add(localPath(p, cwd));
  const trackers = new Set(
    (s.workflow.sources || []).filter((x) => trackingSource(s, x)).map((x) => localPath(x.key, cwd)),
  );
  for (const c of list) if (c.contains) pinned.add(c.path);
  for (const match of t.acceptance.matchAll(/\bupdate\s+(?:the\s+)?[`"']?([\w./-]+\.(?:md|rst|adoc))\b/gi)) {
    const p = localPath(match[1], cwd);
    if (!p || !trackers.has(p) || pinned.has(p)) continue;
    for (const c of list)
      if (c.kind === 'file' && c.path === p) Object.assign(c, { kind: 'documentation', passage: true });
  }
}
export function criteriaFor(s, t, cwd) {
  const f = s.workflow,
    taskText = [t.outcome, t.requirement, t.acceptance].join('\n');
  const single = f.tasks.length === 1;
  const direct = outputs(taskText, cwd);
  const required = [...outputs(s.goal, cwd), ...(f.outputs || [])];
  const list = [
    ...direct,
    ...requiredScripts(t.acceptance, cwd),
    ...visualChecks(t),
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
  // Recording a baseline *for* a later comparison does not perform that
  // comparison. Keep any separate positive clause, typed check or goal.
  const interfaceText = text.replace(
    /(\b(?:record(?:ed)?|captur(?:e|ed)|sav(?:e|ed)|log(?:ged)?|report(?:ed)?)\b[^.;\n]{0,60}?)\b(?:for|as input to) (?:the |a )?(?:(?:later|next|subsequent|downstream) )?browser(?: read[- ]?back)? (?:comparison|validation|check|test)\b/gi,
    '$1',
  );
  if (
    interfaceText
      .split(/[;\n]|(?<=[.!?])\s+/)
      .some(
        (clause) =>
          /\b(?:browser|in chrome|in firefox|in safari|cdp session|file:\/\/ session)\b/i.test(clause) &&
          !/(?:browser[- ]free|without (?:a )?browser|no browser)/i.test(clause),
      )
  )
    list.push({ kind: 'browser' });
  if (
    /\b(?:clean console|(?:no|zero) console (?:errors|messages)|without console errors|console (?:is )?(?:clean|empty))\b/i.test(
      text,
    )
  )
    list.push({ kind: 'console' });
  const running = workload(s, t);
  if (running) list.push(running);
  if (needsProgress(s, t)) list.push({ kind: 'increase' });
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
  if (list.some((c) => c.kind === 'execution' || c.kind === 'run')) {
    trackerUpdates(s, t, cwd, list, required);
    for (const match of t.acceptance.matchAll(
      /\b(?:record|document|report|named|noted|listed|logged)\b[^;\n.!?]{0,140}\b(?:in|to)\s+[`"']?([\w./-]+\.(?:md|rst|adoc))\b/gi,
    )) {
      const p = localPath(match[1], cwd);
      if (p && !list.some((v) => v.path === p)) list.push({ kind: 'documentation', path: p });
    }
  }
  return [...new Map(list.map((x) => [JSON.stringify(x), x])).values()];
}
function trackerPassage(r, task, cwd) {
  // Match an observed passage, not a filename, a generic log heading, or
  // Pi's 'more lines' footer. The complete source remains due at audit.
  const text = normalize(fs.readFileSync(path.resolve(cwd || '.', r.subject), 'utf8')).split('\n');
  const terms = new Set(
    words(task).filter(
      (x) =>
        ![
          'record',
          'update',
          'coverage',
          'progress',
          'status',
          'log',
          'guide',
          'run',
          'offline',
          'operator',
        ].includes(x),
    ),
  );
  let i = (r.offset || 1) - 1;
  for (const line of normalize(r.body).split('\n').slice(0, r.outputLines)) {
    if (line !== text[i++]) break;
    if (!/^\s*#/.test(line) && words(line).some((x) => terms.has(x))) return true;
  }
  return false;
}
const interactionRequired = (task) =>
  /\b(?:interact\w*|click\w*|play\w*|handoff|toggle\w*|auto run|keyboard|pointer)\b/i.test(task);
// A keyboard activation of a focused button is not pointer evidence.
export function mixedInput(task) {
  return /\b(?:keyboard\s*(?:\+|and|&)\s*(?:canvas\s+)?(?:pointer|mouse)|(?:pointer|mouse)\s*(?:\+|and|&)\s*keyboard)\b/i.test(
    task,
  );
}
function modesSatisfied(task, r) {
  if (!mixedInput(task)) return true;
  return (
    !!r.session &&
    r.modes?.includes('keyboard') &&
    (r.modes.includes('surface') ||
      (!/\bcanvas\s+(?:pointer|mouse)\b/i.test(task) && r.modes.includes('pointer')))
  );
}
function consoleClear(r, task) {
  // A filtered page, an empty array printed within a log message, or a
  // different tab cannot establish that the observed run was silent.
  const messages = /\b(?:no|zero) console messages|console (?:is )?empty\b/i.test(task);
  if (r.filtered && (messages || r.filtered !== 'errors')) return false;
  if (/\bmsgid\s*=|\[(?:error|warn|log|info)\]/i.test(r.body)) return false;
  return (
    /\bno (?:console )?messages\b|\b0 (?:console )?messages\b|^\s*\[\s*\]\s*$/i.test(r.body) ||
    (!messages && /\b0 (?:console )?errors\b/i.test(r.body))
  );
}
// One reading per receipt, in observation order. Never manufacture a delta
// by comparing different characters, pages or two numbers in one response.
function increasePair(hits, seen, activation, target) {
  const readings = new Map();
  for (const r of seen) {
    if (!(['browser', 'execution'].includes(r.kind) || r.observed)) continue;
    if (r.telemetry?.listed || (target && !liveReading(r, target === 'character'))) continue;
    const key = r.page ? 'page:' + r.page : r.invocation;
    if (!key || (activation && (key !== activation.invocation || !witness(activation, [r], [r])))) continue;
    const values = [...r.body.matchAll(/\b(?:xp|experience points?)\b["' :=]+(\d[\d,]*)/gi)];
    if (values.length !== 1) continue;
    const n = Number(values[0][1].replaceAll(',', ''));
    if (!Number.isSafeInteger(n)) continue;
    if (!r.page && r.observed && (!r.telemetry || r.telemetry.data.xp !== n)) continue;
    const subject = r.telemetry ? key + ':' + r.telemetry.owner : key;
    if (!readings.has(subject)) {
      if (!cited(hits, r)) continue;
      readings.set(subject, []);
    }
    readings.get(subject).push({ n, r });
  }
  for (const values of readings.values()) {
    const { r } = values[0];
    if (values.at(-1).n > values[0].n && cited(hits, values.at(-1).r))
      return {
        kind: 'increase',
        ...(target ? { target } : {}),
        receipts: [r.digest, values.at(-1).r.digest],
        ...(!r.page && r.telemetry ? { invocation: r.invocation, owner: r.telemetry.owner } : {}),
      };
  }
}
function requireCriterion(c, hits, all, cwd, task) {
  const fail = (msg) => {
    throw Error(`${task.match(/^T\d+\b/)?.[0] || task}: ${msg}`);
  };
  const matches = hits.filter(
    (v) => !c.path || v.subject === c.path || v.runs?.includes(c.path) || v.versions?.[c.path],
  );
  switch (c.kind) {
    case 'file': {
      const gap = readCoverage(all, c.path, cwd);
      if (!matches.some((v) => v.subject === c.path) || !gap.complete || !version(c.path, cwd)) {
        const help = gap.complete
          ? ' Cite its current read ID.'
          : gap.limit
            ? ` Missing: read offset=${gap.offset} limit=${gap.limit}; keep prior current ranges.`
            : '';
        fail('Read and cite the complete current deliverable ' + c.path + '.' + help);
      }
      if (
        c.contains &&
        !all.some((v) => v.subject === c.path && !v.image && v.body.includes(c.contains) && current(v, cwd))
      )
        fail('Required text not observed in ' + c.path + '.');
      break;
    }
    case 'documentation':
      if (c.passage && matches.some((v) => v.arguments?.includes(c.path)))
        return requireCriterion({ kind: 'file', path: c.path }, hits, all, cwd, task);
      if (
        !matches.some(
          (v) =>
            v.name === 'read' &&
            v.subject === c.path &&
            v.versions?.[c.path] &&
            current(v, cwd) &&
            (!c.passage || trackerPassage(v, task, cwd)),
        )
      )
        fail('Cite the recorded evidence in ' + c.path + '. Read the relevant passage, not just a heading.');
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
    case 'screenshot': {
      const images = matches.filter((r) => screenshot(c, r) && current(r, cwd));
      if (new Set(images.map((r) => r.versions[r.subject])).size < c.minimum)
        fail(
          c.existing
            ? 'Read and cite the supplied images.'
            : 'Capture each requested view with scoped take_screenshot to a new workspace file, then read and cite the distinct current images.',
        );
      break;
    }
    case 'pixels':
      if (!matches.some((r) => r.kind === 'pixels' && r.page && r.rows >= c.minimum && current(r, cwd)))
        fail(
          'Inspect drawn pixels on every visible canvas using the fixed measurement. Empty, uniform or missing rows are not evidence.',
        );
      break;
    case 'browser':
      if (
        !matches.some((v) => v.kind === 'browser' && v.page && (!interactionRequired(task) || v.interacted))
      )
        fail('Inspect the browser result after the required interaction.');
      if (
        mixedInput(task) &&
        !matches.some((v) => v.kind === 'browser' && v.interacted && modesSatisfied(task, v))
      )
        fail(
          'Observe keyboard and pointer results on the same tab, with snapshots before and after each. For a canvas pointer check, click the surface or a visible named hit target, not a menu.',
        );
      break;
    case 'console':
      if (
        !matches.some(
          (v) =>
            v.kind === 'console' &&
            v.page &&
            hits.some(
              (x) =>
                x.kind === 'browser' &&
                x.page === v.page &&
                (!interactionRequired(task) || x.interacted) &&
                modesSatisfied(task, x) &&
                (!mixedInput(task) || v.session === x.session),
            ) &&
            consoleClear(v, task),
        )
      )
        fail('Inspect console messages on the tested page; a screenshot is insufficient.');
      break;
    case 'running':
      if (!witness(c, hits, all))
        fail(
          'Use a fresh read-only observation identifying the requested workload as running. Host or CODE status alone is insufficient. Do not start a duplicate.',
        );
      break;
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
function screenshot(c, r) {
  return (
    r.image &&
    r.presented &&
    (r.capture || c.existing) &&
    r.versions?.[r.subject] &&
    (!c.prefix || r.subject.startsWith(c.prefix))
  );
}
// Progress only. Never feed these markers into verifyTask or verifyAudit.
// A repeated control, repeated result, renamed frame or new tab cannot mint
// more progress. Limit partial credit to the requested coverage.
export function browserProgress(task, checks, hits, revision) {
  const old = task.browserProgress;
  const steps = old?.revision === revision ? [...old.steps] : [];
  const start = steps.length;
  const shots = checks.find((c) => c.kind === 'screenshot');
  const pixels = checks.find((c) => c.kind === 'pixels');
  for (const r of hits) {
    const add = (kind, key, limit, extra = {}) => {
      const prior = steps.filter((x) => x.kind === kind);
      if (prior.length < limit && !prior.some((x) => x.key === key || (extra.view && x.view === extra.view)))
        steps.push({ kind, key, id: r.digest, ...extra });
    };
    if (shots && screenshot(shots, r)) add('image', r.versions[r.subject], shots.minimum);
    if (pixels && r.kind === 'pixels' && r.rows >= pixels.minimum && r.page) add('pixels', 'drawn', 1);
    if (
      (shots || pixels || checks.some((c) => c.kind === 'browser')) &&
      r.kind === 'browser' &&
      r.interacted &&
      r.uiStep?.session
    )
      add('interaction', r.uiStep.action, 8, { view: r.uiStep.view });
  }
  if (steps.length === start) return false;
  task.browserProgress = { revision, steps };
  return true;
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
        case 'screenshot':
          return screenshot(c, r);
        case 'pixels':
          return r.kind === 'pixels' && r.rows >= c.minimum;
        case 'source':
          return r.url && (!c.url || c.url === r.url);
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
// Creative direction is reviewed, not a machine-verifiable assertion.
// Never waive an explicit request for a human test or approval.
export function reviewTaste(s, t, criteria, summary) {
  if (
    !s.goalLoop ||
    !criteria.some((c) => c.kind === 'subjective') ||
    !/\b(create|build|design|develop|implement|make|improve|finish)\b/i.test(s.goal) ||
    /\b(?:approval|sign.off|user testing|human (?:testing|feedback|review|playtest)|survey|prove|demonstrate that)\b/i.test(
      s.goal,
    ) ||
    t.criteria?.some((c) => c.kind === 'subjective')
  )
    return criteria;
  if (
    !/\b(?:subjective|personal (?:taste|preference)|matter of taste|not (?:human[- ]tested|playtested)|(?:fun|appeal|enjoyment) (?:is )?(?:unverified|not verified))\b/i.test(
      summary,
    ) ||
    /\b(?:not|isn't) subjective\b/i.test(summary)
  )
    throw Error(
      'Separate measured results from taste. Give a critical assessment and explicitly state that personal appeal is subjective.',
    );
  return criteria.filter((c) => c.kind !== 'subjective');
}
export function verifyTask(s, t, hits, seen, cwd, summary = '') {
  const criteria = reviewTaste(s, t, criteriaFor(s, t, cwd), summary);
  const scope = [
    t.outcome,
    t.requirement,
    t.acceptance,
    ...(s.workflow.tasks.length === 1 ? [s.goal] : []),
  ].join(' ');
  const activation = criteria.find((c) => c.kind === 'running');
  const active = activation && witness(activation, hits, seen);
  if (activation && !active) requireCriterion(activation, hits, seen, cwd, t.id);
  if (
    activation &&
    /\b(?:cannot|can['’]t|does(?:n['’]t| not)|unable to|did not|could not) (?:identify|confirm|verify|establish) (?:the |an? )?(?:script|worker|job|service|runner|active|running)\b|\b(?:identity|workload|script|runner) (?:is )?(?:unknown|unconfirmed|unverified|not running)\b/i.test(
      summary,
    )
  )
    throw Error(`${t.id}: Report the identified running workload, or submit working with the actual gap.`);
  const ordinary = criteria.filter((c) => !['running', 'increase'].includes(c.kind));
  for (const c of ordinary) requireCriterion(c, hits, seen, cwd, t.id + ' ' + t.acceptance);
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
  let bound = bindCriteria(ordinary, hits);
  if (activation) bound.push({ ...activation, ...active });
  if (criteria.some((c) => c.kind === 'increase') || (activation && progressClaim(summary))) {
    const pair = increasePair(hits, seen, activation && { ...activation, ...active }, progressTarget(s, t));
    if (!pair)
      throw Error(
        `${t.id}: Cite before and after XP measurements showing an actual increase on the same subject.`,
      );
    bound.push(pair);
  }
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
        (v.observed && (!t.operatorRevision || relevant(t.outcome, v))) ||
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
    const required = workload(s, t);
    const binding = required && boundWorkload(t, required);
    if (unsupportedStatus(s, t))
      throw Error(`Recheck ${t.id}: historical status did not establish the requested outcome.`);
    if (binding) requireCriterion(binding, hits, seen, cwd, t.id);
    const pair = boundProgress(t);
    if (
      pair?.invocation &&
      !increasePair(
        hits.filter((r) => r.invocation === pair.invocation && r.telemetry?.owner === pair.owner),
        seen,
        binding,
        pair.target,
      )
    )
      throw Error(`Recheck ${t.id}: cite fresh before and after XP measurements for the same target.`);
    for (const c of t.verifiedCriteria) {
      if (c.receipts && (!c.receipts.length || c.receipts.some((id) => !t.proof.some((p) => p.id === id))))
        throw Error('Missing criterion receipt for ' + t.id);
      if (c.kind === 'file') requireCriterion(c, hits, seen, cwd, 'Final audit ' + t.id);
      if (c.kind === 'screenshot')
        for (const id of c.receipts) {
          const p = t.proof.find((v) => v.id === id);
          if (
            (!p?.capture && !c.existing) ||
            !hits.some(
              (r) =>
                r.image &&
                r.presented &&
                r.subject === p.path &&
                r.versions[r.subject] === p.versions[p.path] &&
                current(r, cwd),
            )
          )
            throw Error(`Final audit ${t.id}: read and cite the current screenshot ${p?.path}.`);
        }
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
    const behavioral = t.verifiedCriteria.some((c) => ['execution', 'run'].includes(c.kind));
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
            (p.invocation &&
              r.invocation === p.invocation &&
              (r.kind === 'execution' ||
                (!behavioral && [binding?.invocation, pair?.invocation].includes(r.invocation)))),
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
    criteria.some((c) => !['execution', 'documentation', 'run'].includes(c.kind) || c.contains || c.passage)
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
    const missingRun = requiredScripts(t.acceptance, cwd).some(
      (c) =>
        !t.proof?.some((p) => p.kind === 'execution' && p.runs?.includes(c.path) && p.versions?.[c.path]),
    );
    const weak =
      unsupportedStatus(s, t) ||
      (mixedInput(t.acceptance) &&
        t.verifiedCriteria?.some((c) => c.kind === 'browser') &&
        !t.proof?.some((p) => p.kind === 'browser' && modesSatisfied(t.acceptance, p))) ||
      visualChecks(t).some((c) => !t.verifiedCriteria?.some((b) => b.kind === c.kind && b.receipts?.length));
    if (
      !weak &&
      !missingRun &&
      t.verifiedCriteria?.length &&
      t.proof?.length &&
      t.proof.every((p) => p.versions)
    ) {
      if (
        t.verifiedCriteria.some((c) => !c.receipts) ||
        t.proof.some((p) => trackers.includes(p.path) && !p.citation)
      )
        classifyCitations(s, t, cwd, { legacy: true });
      continue;
    }
    if (!weak && !missingRun && restoreContract(s, t, cwd)) {
      classifyCitations(s, t, cwd, { legacy: true });
      restored.push(t.id);
      continue;
    }
    // A missing identity is not a proven regression. Do not cascade a rebuild
    // through dependents. Gate them until their prerequisite is verified.
    t.previous = { summary: t.summary, proof: t.proof || [], verifiedCriteria: t.verifiedCriteria };
    if (weak) {
      t.previousAttempt = { iteration: s.i, finding: t.lastFinding, remaining: t.remaining };
      delete t.remaining;
      delete t.lastFinding;
    }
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
