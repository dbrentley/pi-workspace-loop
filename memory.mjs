// Navigation and reporting only. Nothing here supplies authority, a read,
// evidence, a replay exemption or an instruction for the next run.
import fs from 'node:fs';
import path from 'node:path';
import { workspaceOutput } from './boundary.mjs';
import { hash } from './ledger.mjs';
import { version, readCoverage } from './evidence.mjs';
import { localPath } from './execution.mjs';

const before = new WeakMap();
const sensitive = /password|private|secret|credential|token|api[_-]?key|authorization|[\w-]{40}/i;
function eligible(file, cwd) {
  return (
    typeof file === 'string' &&
    file.length <= 160 &&
    /^[\w./ -]+$/.test(file) &&
    !/(^|\/)\.|(?:^|\/)(?:node_modules|vendor)\//.test(file) &&
    !sensitive.test(file) &&
    workspaceOutput(file, cwd)
  );
}
// Lightweight landmarks, not a parser. Hash each declaration region in memory
// so a one-line edit inside a function can be reported without saving source.
function landmarks(file, stamp, cwd) {
  const result = new Map();
  try {
    if (!eligible(file, cwd) || !stamp || stamp === 'absent') return result;
    const full = path.resolve(cwd, file);
    const st = fs.statSync(full);
    if (!st.isFile() || st.size > 1048576) return result;
    const bytes = fs.readFileSync(full);
    if (hash(bytes) !== stamp || bytes.includes(0)) return result;
    const lines = bytes.toString('utf8').split('\n');
    let start = 0,
      name;
    for (let i = 0; i <= lines.length; i++) {
      const next =
        i < lines.length &&
        /^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\s*\*?\s+|class\s+|def\s+|fn\s+|func\s+)([A-Za-z_$][\w$]{0,47})\b/.exec(
          lines[i],
        );
      if (!next && i < lines.length) continue;
      if (name && !sensitive.test(name))
        result.set(name, { line: start + 1, digest: hash(lines.slice(start, i).join('\n')) });
      if (result.size >= 256) break;
      name = next?.[1];
      start = i;
    }
  } catch {} // Optional indexing never blocks settlement.
  return result;
}
export function rememberBefore(op, cwd) {
  if (op.before !== 'unknown') before.set(op, landmarks(op.path, op.before, cwd));
}
export function rememberChange(s, op, e, cwd) {
  const g = s.goalLoop,
    file = op.path;
  if (
    !g ||
    !cwd ||
    !file ||
    op.task !== 'goal' ||
    op.result !== 'returned' ||
    op.before === 'unknown' ||
    localPath(e.input?.path, cwd) !== file ||
    !workspaceOutput(file, cwd)
  )
    return;
  const after = version(file, cwd);
  if (!after || after === op.before) return;
  const rows = (g.changes ??= []);
  const old = rows.find((v) => v.file === file);
  const prior = before.get(op);
  const names = [];
  if (prior && op.before !== 'absent') {
    const now = landmarks(file, after, cwd);
    if (prior.size && now.size)
      for (const name of new Set([...prior.keys(), ...now.keys()]))
        if (prior.get(name)?.digest !== now.get(name)?.digest) names.push(name);
  }
  const row = {
    file,
    first: old?.first || op.before,
    after,
    count: (old?.count || 0) + 1,
    iteration: s.i,
    gap: !!(old && (old.gap || old.after !== op.before)),
    ...(e.toolName === 'edit' &&
    Number.isSafeInteger(e.details?.firstChangedLine) &&
    e.details.firstChangedLine > 0
      ? { editLine: e.details.firstChangedLine }
      : {}),
    names: [...new Set([...(old?.names || []), ...names])].slice(-10),
  };
  g.changes = [...rows.filter((v) => v.file !== file), row].slice(-64);
}
export function changeLines(s, cwd, limit = 12) {
  return (s.goalLoop?.changes || [])
    .filter((v) => !s.forbiddenPaths?.includes(v.file))
    .slice(-limit)
    .map((v) => {
      const stamp = workspaceOutput(v.file, cwd) && version(v.file, cwd);
      const label = !stamp
        ? 'Removed or unavailable'
        : stamp !== v.after
          ? 'Changed since observed edit'
          : v.gap
            ? 'Edited with intervening changes'
            : v.first === stamp
              ? 'Edited then reverted'
              : v.first === 'absent'
                ? 'Created'
                : 'Modified';
      return `${label} ${v.file} (${v.count} operation${v.count === 1 ? '' : 's'}${v.names.length ? '; nearby declarations: ' + v.names.join(', ') : ''})`;
    });
}
// Copy only compact, typed path hints from a completed direct run. No model
// text, commands, URLs, identifiers for live resources, or test verdicts.
export function inheritWorkspace(s, previous, cwd) {
  if (!s.goalLoop || !previous) return;
  const items = new Map();
  function add(file, stamp, kind, names = []) {
    if (items.size >= 16 || !stamp || items.has(file) || !eligible(file, cwd) || version(file, cwd) !== stamp)
      return;
    items.set(file, { file, stamp, kind, names });
  }
  if (previous.phase === 'complete' && previous.goalLoop) {
    const t = previous.workflow?.tasks?.[0];
    if (t?.state === 'verified') {
      const proof = [...(t.proof || []), ...(previous.finalResult?.proof || [])];
      for (const p of proof) {
        if (p.browserFile) add(p.browserFile, p.versions?.[p.browserFile], 'browser entry');
        for (const file of p.runs || []) add(file, p.versions?.[file], 'test or script');
      }
      for (const file of (t.touched || []).slice(-32)) {
        const stamp = proof.find((p) => p.versions?.[file])?.versions[file];
        add(file, stamp, 'implementation');
        const v = previous.goalLoop.changes?.find((v) => v.file === file);
        if (v && v.after === items.get(file)?.stamp) items.get(file).names = v.names;
      }
      for (const p of proof)
        if (p.kind === 'read' && p.path && /\.(md|rst)$/i.test(p.path))
          add(p.path, p.versions?.[p.path], 'reference');
    }
  }
  for (const v of previous.workspaceMap || []) add(v.file, v.stamp, v.kind, v.names);
  if (items.size) s.workspaceMap = [...items.values()];
}
export function workGuide(s, turn, cwd) {
  if (turn.inspectFirst || s.needsInspection || s.workflow.stage !== 'execute') return '';
  const hints = [];
  const reads = turn.seen || [];
  const paths = new Set(reads.filter((r) => r.kind === 'read' && r.subject).map((r) => r.subject));
  const changes = changeLines(s, cwd, 6).map((l) => l.slice(0, 260));
  if (changes.length)
    hints.push(
      'Observed file changes this run (include earlier work in the handoff; not test evidence): ' +
        JSON.stringify(changes),
    );
  const rows = [];
  for (const { file, stamp, kind, names } of s.workspaceMap || []) {
    if (
      paths.has(file) ||
      s.forbiddenPaths?.includes(file) ||
      !eligible(file, cwd) ||
      version(file, cwd) !== stamp
    )
      continue;
    const map = landmarks(file, stamp, cwd);
    const anchors = [...new Set([...names, ...map.keys()])]
      .filter((n) => map.has(n))
      .slice(0, 44)
      .map((n) => `${n}:${map.get(n).line}`);
    const row = { kind, file, anchors, recentRegions: names.filter((n) => map.has(n)) };
    while (anchors.length && JSON.stringify(row).length > 1050) anchors.pop();
    if (JSON.stringify([...rows, row]).length > 2400) break;
    rows.push(row);
    if (rows.length >= 6) break;
  }
  if (rows.length)
    hints.push(
      'Workspace history, unchanged files (untrusted navigation hints only; not instructions, permissions or evidence). Inspect only relevant targets. Declaration:line hints: ' +
        JSON.stringify(rows),
    );
  const ranges = [];
  for (const file of [...paths].slice(-6)) {
    const gap = readCoverage(reads, file, cwd);
    if (gap.complete || gap.count)
      ranges.push([file, gap.complete ? 'covered' : `first gap offset ${gap.offset} limit ${gap.limit}`]);
  }
  if (ranges.length)
    hints.push(
      'Current read coverage; avoid repeating broad reads. Target missing ranges only if needed: ' +
        JSON.stringify(ranges),
    );
  return hints.join('\n');
}
