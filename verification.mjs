// These checks deliberately recognize a small grammar. They compare observed tool
// subjects, never an agent's description of what a command allegedly did.
import path from 'node:path';
import { createHash } from 'node:crypto';

import { lstatSync, realpathSync } from 'node:fs';
import { localPath, executions } from './execution.mjs';
import { current, covers, refreshEvidence, version } from './evidence.mjs';
import { record, hash } from './ledger.mjs';
import { rememberBefore, rememberChange } from './memory.mjs';
export { localPath, executions };
const atom = '(?:[\\w./-]+\\.[a-zA-Z0-9]+|[A-Z][A-Z0-9_]{1,})';
const subject = `[\x60]?(${atom})[\x60]?`;
export function inferRequirements(text) {
  const req = [];
  // An anchor verb followed immediately by a concrete file, or a concrete script
  // explicitly required to succeed. Don't infer an execution merely from its suffix.
  const add = (kind, p) => {
    if (p && (p.includes('.') || /^[A-Z][A-Z0-9_]+$/.test(p))) req.push({ kind, path: p });
  };
  for (const sentence of text.split(/[;\n]|(?<=[.!?])\s+/)) {
    if (/\b(?:not|never|avoid|unless|if|without|don't|either|or|optionally)\b/i.test(sentence)) continue;
    let previous = null;
    for (const raw of sentence.split(/\s+(?:and|then)\s+|,\s*/i)) {
      const part = raw.trim().replace(/[.!?]$/, '');
      const pass = part.match(
        new RegExp(
          `^(?:(?:verify|check)\\s+)?(?:that\\s+)?(?:running\\s+)?${subject}\\s+(?:succeeds|exits (?:with (?:code )?)?0)$`,
          'i',
        ),
      );
      if (pass) {
        add('run', pass[1]);
        previous = null;
        continue;
      }
      const cmd = part.match(
        new RegExp(
          `^(?:please\\s+)?(read|inspect|verify|run|execute)\\s+(?:the\\s+)?${subject}(?=\\s|$)`,
          'i',
        ),
      );
      if (cmd) {
        previous = /^(?:run|execute)$/i.test(cmd[1]) ? 'run' : 'read';
        add(previous, cmd[2]);
        continue;
      }
      const bare = part.match(new RegExp(`^${subject}$`));
      if (bare && previous) add(previous, bare[1]);
      else previous = null;
    }
  }
  return req;
}
export function addRequirements(s, items, cwd) {
  const merged = [...(s.requirements || [])];
  for (const item of items) {
    if (!['read', 'run'].includes(item?.kind)) throw Error('requirement kind must be read or run');
    const p = localPath(item.path, cwd);
    if (!p) throw Error('requirement must name a workspace file');
    const id = createHash('sha256')
      .update(item.kind + '\0' + p)
      .digest('hex')
      .slice(0, 12);
    if (!merged.some((v) => v.id === id)) merged.push({ id, kind: item.kind, path: p, proof: null });
  }
  s.requirements = merged;
}
export function invalidate(s, changed) {
  for (const v of s.requirements || [])
    if (!changed || v.kind === 'run' || v.path === changed) {
      v.proof = null;
      delete v.versions;
    }
  if (changed) refreshEvidence(s, undefined, changed);
}
export function observe(s, receipts, cwd) {
  let advanced = false;
  for (const v of s.requirements || []) {
    if (v.proof && v.versions && !current(v, cwd)) v.proof = null;
    const hit = receipts.find(
      (r) =>
        current(r, cwd) &&
        (v.kind === 'read'
          ? r.name === 'read' && r.subject === v.path && covers(receipts, v.path, cwd)
          : r.runs?.includes(v.path)),
    );
    if (hit) {
      advanced ||= !v.proof;
      v.proof = hit.digest;
      v.versions = hit.versions || {};
    }
  }
  return advanced;
}
export function describe(s) {
  return (s.requirements || []).map((v) => `${v.proof ? '[x]' : '[ ]'} ${v.kind} ${v.path}`).join('; ');
}

// The journal is committed BEFORE a tool can run. It records intent, not file contents.
const fingerprint = (text) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
function editedImage(before, edits) {
  if (typeof before !== 'string' || !Array.isArray(edits) || !edits.length) return null;
  const ranges = [];
  for (const edit of edits) {
    if (typeof edit?.oldText !== 'string' || !edit.oldText || typeof edit.newText !== 'string') return null;
    const at = before.indexOf(edit.oldText);
    if (at < 0 || at !== before.lastIndexOf(edit.oldText)) return null;
    ranges.push([at, at + edit.oldText.length, edit.newText]);
  }
  let boundary = before.length;
  for (const [a, b, replacement] of ranges.sort((x, y) => y[0] - x[0])) {
    if (b > boundary) return null;
    before = before.slice(0, a) + replacement + before.slice(b);
    boundary = a;
  }
  return before;
}
const signature = (name, input) =>
  createHash('sha256')
    .update(
      JSON.stringify([name, input.content ?? null, (input.edits || []).map((e) => [e.oldText, e.newText])]),
    )
    .digest('hex');
export function duplicate(s, name, input, cwd) {
  if (!['write', 'edit'].includes(name)) return false;
  const p = localPath(input?.path, cwd);
  return !!p && s.reconciled?.['path:' + p] === signature(name, input);
}
export function remember(s, j, key) {
  if (j.signatures?.['path:' + key]) {
    s.reconciled ??= {};
    s.reconciled['path:' + key] = j.signatures['path:' + key];
  }
}
const callKey = (id) => (typeof id === 'string' ? fingerprint(id).slice(0, 16) : null);
// Some shell wrappers report a successful tail/echo even when their explicit
// timeout status says the child did not finish. This is negative evidence only.
export function checkResult(e) {
  if (!['bash', 'powershell'].includes(e.toolName)) return e;
  const status = e.structuredContent?.exit_code ?? e.details?.exitCode;
  const masked =
    /\btimeout\b/i.test(e.input?.command || '') &&
    e.content?.some((x) => /^\s*EXIT(?:_CODE)?\s*[:=]\s*124\b/im.test(x.text || ''));
  if (masked || (status != null && status !== 0))
    return { ...e, isError: true, details: { ...e.details, exitCode: masked ? 124 : status } };
  return e;
}
export function opaqueResult(s, e, confined = false, cwd) {
  const key = callKey(e.toolCallId),
    j = s.pendingEffects;
  if (!key || !j) return false;
  const op = [...(j.operations || []), ...(j.files || [])].findLast(
    (x) => x.id === key && x.tool === e.toolName && x.result === 'pending',
  );
  if (!op) return false;
  if (op.inspection && op.tool === 'bash' && op.command !== hash(String(e.input?.command || ''))) {
    // The intent identifies a different operation. Never exempt the observed
    // command as an inspection or assume we could identify a later replay.
    delete op.inspection;
    j.lostUncertain = true;
  }
  op.result = e.isError || (e.details?.exitCode != null && e.details.exitCode !== 0) ? 'error' : 'returned';
  if (
    op.result === 'error' &&
    op.tool === 'edit' &&
    op.path &&
    e.content?.some((x) => /oldText must match|could not find (?:edits|the exact text)/i.test(x.text || ''))
  ) {
    // A stale patch is not permission to replace the file, even after a restart.
    s.keptFiles = [...new Set([...(s.keptFiles || []), op.path])];
    op.mismatch = true;
  }
  if (confined) {
    op.isolated = true;
    if (op.result === 'error') {
      op.isolatedFailure = true;
      // An invisible browser executable in a mount namespace is not a failed
      // assertion or permission to widen the sandbox. Persist no host path.
      if (
        e.content?.some((x) =>
          /\bspawn(?:Sync)? [^\r\n]{0,400}(?:chrome(?:-headless-shell)?|chromium|firefox)(?:\.exe)? ENOENT\b/i.test(
            x.text || '',
          ),
        )
      )
        op.launcherMissing = true;
    }
  }
  if (op.path && s.goalLoop) rememberChange(s, op, e, cwd);
  record(s, 'result', { id: key, result: op.result, isolated: !!confined });
  return true;
}
export function opaqueLabel(s) {
  const ops = s.pendingEffects?.operations || [];
  const uncertain = ops.filter((o) => o.result !== 'returned');
  return ops.length
    ? (uncertain.length ? 'Unconfirmed calls: ' : 'Recent calls (a return is not proof of effects): ') +
        (uncertain.length ? uncertain : ops)
          .slice(-8)
          .map((o) => `${o.tool} (iteration ${o.iteration}, ${o.result}, ${o.id})`)
          .join('; ')
    : 'Older checkpoint: no per-call record. Inspect the preceding iteration in the Pi session.';
}
function beforeImage(p, cwd = process.cwd()) {
  try {
    const full = path.resolve(cwd, p),
      parent = realpathSync(path.dirname(full));
    if (!localPath(path.join(parent, path.basename(full)), realpathSync(cwd))) return 'unknown';
    const info = lstatSync(full, { throwIfNoEntry: false });
    return info ? version(p, cwd) || 'unknown' : 'absent';
  } catch {
    return 'unknown';
  }
}
export function journal(s, name, input, cwd, previous = [], callId, guard = {}) {
  const j = (s.pendingEffects ??= { paths: [], opaque: false });
  const p = ['write', 'edit'].includes(name) ? localPath(input?.path, cwd) : null;
  const id = callKey(callId),
    op = { id, tool: name, iteration: s.i, task: s.workflow?.active, result: 'pending', ...guard };
  if (p) {
    const key = 'path:' + p;
    if (!j.paths.includes(p)) j.paths.push(p);
    j.expected ??= {};
    j.signatures ??= {};
    j.signatures[key] = signature(name, input);
    const before = previous.findLast((r) => r.subject === p && r.fullRead)?.body;
    const expected = name === 'write' ? input.content : editedImage(before, input.edits);
    if (typeof expected === 'string') j.expected[key] = fingerprint(expected);
    else delete j.expected[key];
    Object.assign(op, { path: p, before: beforeImage(p, cwd) });
    if (s.goalLoop) rememberBefore(op, cwd);
    (j.files ??= []).push(op);
  } else {
    j.opaque = true;
    if (!id) j.lostUncertain = true;
    (j.operations ??= []).push(op);
  }
  record(s, 'intent', {
    id,
    tool: name,
    task: op.task,
    target: p ? hash(p) : op.fingerprint,
    preimage: op.before,
    expected: p ? j.expected['path:' + p] : undefined,
  });
  if (!guard.isolated) invalidate(s, p);
}
// An exact-match rejection is not a partially completed design change. Bind
// the returned failure to one journaled edit of the run's own draft. This
// identifies a recovery candidate, never evidence that the edit succeeded.
export function rejectedDesignEdit(s, cwd) {
  const j = s.pendingEffects,
    d = s.design;
  if (!d?.claimed || !j || j.opaque || j.lostUncertain || j.paths?.length !== 1) return;
  const file = localPath(d.file, cwd);
  if (!file || j.paths[0] !== file || (j.review && j.review !== file) || !j.signatures?.['path:' + file])
    return;
  const op = j.files?.at(-1);
  if (
    op?.tool === 'edit' &&
    op.id &&
    op.result === 'error' &&
    op.mismatch === true &&
    op.path === file &&
    /^[a-f0-9]{64}$/.test(op.before) &&
    j.files.slice(0, -1).every((x) => x.result === 'returned' && x.path === file)
  )
    return op;
}
function unchangedDraft(op, e, body, cwd) {
  if (e.isError || e.details?.truncation?.truncated || !body || e.content.some((x) => x.type !== 'text'))
    return false;
  try {
    const info = lstatSync(path.resolve(cwd, op.path));
    return (
      info.isFile() &&
      info.nlink === 1 &&
      beforeImage(op.path, cwd) === op.before &&
      covers(
        [{ name: 'read', subject: op.path, body, fullRead: true, versions: { [op.path]: op.before } }],
        op.path,
        cwd,
      )
    );
  } catch {
    return false;
  }
}
export function reconcileRead(s, e, cwd, { keepCurrent = false } = {}) {
  const j = s.pendingEffects;
  if (!j || e.toolName !== 'read' || (e.input?.offset ?? 1) !== 1 || e.input?.limit != null) return false;
  const key = localPath(e.input?.path, cwd);
  if (!key || !j.paths.includes(key)) return false;
  if (e.isError && !missingRead(e)) return false;
  const attempts = j.files?.filter((o) => o.path === key) || [];
  if (
    missingRead(e) &&
    attempts.length === 1 &&
    attempts[0].tool === 'write' &&
    attempts[0].result !== 'returned' &&
    attempts[0].before === 'absent' &&
    beforeImage(key, cwd) === 'absent'
  ) {
    j.paths = j.paths.filter((p) => p !== key);
    delete j.review;
    delete j.reviewCause;
    (s.uncreated ??= []).push(key);
    record(s, 'absent-output', { id: attempts[0].id });
    return true;
  }
  // Keep is a no-op on disk, never a claim that the interrupted edit succeeded.
  // Limit this policy to individually journaled file mutations and observed text.
  const expectedImage = j.expected?.['path:' + key],
    body = (e.content || [])
      .filter((x) => x.type === 'text')
      .map((x) => x.text)
      .join('\n');
  const rejected = rejectedDesignEdit(s, cwd);
  if (rejected && unchangedDraft(rejected, e, body, cwd)) {
    remember(s, j, key);
    s.keptFiles = [...new Set([...(s.keptFiles || []), key])];
    j.paths = [];
    // The ledger retains the failure; do not let it poison a new corrected
    // edit in the same dispatch or credit the old proposal as a revision.
    j.files = [];
    delete j.review;
    delete j.reviewCause;
    delete j.expected?.['path:' + key];
    record(s, 'design-edit-rejected', { id: rejected.id, preimage: rejected.before });
    return true;
  }
  if (rejected) {
    j.review = key;
    j.reviewCause = e.details?.truncation?.truncated ? 'truncated' : 'changed-since-rejection';
    return true;
  }
  if (
    keepCurrent &&
    j.signatures?.['path:' + key] &&
    !e.isError &&
    e.content?.some((x) => x.type === 'text') &&
    !e.content.some((x) => x.type === 'image') &&
    (!expectedImage || e.details?.truncation?.truncated || fingerprint(body) !== expectedImage)
  ) {
    s.keptFiles ??= [];
    if (!s.keptFiles.includes(key)) s.keptFiles.push(key);
    remember(s, j, key);
    j.paths = j.paths.filter((p) => p !== key);
    if (j.review === key) {
      delete j.review;
      delete j.reviewCause;
    }
    return true;
  }
  if (e.details?.truncation?.truncated) {
    j.review = key;
    j.reviewCause = 'truncated';
    return true;
  }
  delete j.reviewCause;
  const expected = j.expected?.['path:' + key];
  if (!expected) {
    j.review = key;
    return true;
  }
  if (expected) {
    const body =
      e.content
        ?.filter((x) => x.type === 'text')
        .map((x) => x.text)
        .join('\n') ?? '';
    if (e.isError || fingerprint(body) !== expected) {
      j.review = key;
      return true;
    }
  }
  remember(s, j, key);
  j.paths = j.paths.filter((p) => p !== key);
  if (j.review === key) delete j.review;
  return true;
}
export function missingRead(e) {
  return (
    e.toolName === 'read' &&
    e.isError === true &&
    e.content?.some((x) => x.type === 'text' && /\bENOENT\b|no such file or directory/i.test(x.text))
  );
}
export const unresolved = (s) => !!(s.pendingEffects?.opaque || s.pendingEffects?.paths?.length);
export function blocker(s, r, fields, env) {
  const msg = fields.next;
  // Never force additional probing when authorization, privacy or user input is at issue.
  if (
    ['permission', 'sensitive-input'].includes(r.blocker?.kind) ||
    /\b(permission|denied|private|credential|password|secret|approval|forbidden|not authorized)\b/i.test(msg)
  )
    return { pause: true, reason: 'Permission/input needed: ' + msg };
  const missing =
    r.blocker?.kind === 'missing-file' ||
    /\b(missing|not found|does not exist|provide|supply|cannot find|locate)\b/i.test(msg);
  const named = (s.requirements || []).filter(
    (v) =>
      v.kind === 'read' &&
      msg
        .toLowerCase()
        .split(/[^\w./-]+/)
        .includes(path.basename(v.path).toLowerCase()),
  );
  // A bare acronym in prose is not a path. Preserve declared extensionless
  // inputs and explicit file references, but don't route 'provide API status'
  // into a forced read, or let API shadow a later concrete path.
  const explicit = msg.match(/(?:\bfile\s*:?\s+|[`"'])([A-Z][A-Z0-9_]+)(?=[`"',:;.!?\s]|$)/)?.[1];
  const dotted = msg.match(/(?:^|\s|[`"'])([\w./-]+\.[a-zA-Z0-9]+)(?=[`"',:;.!?\s]|$)/)?.[1];
  const file =
    r.blocker?.path ||
    dotted ||
    (named.length === 1 ? named[0].path : null) ||
    explicit ||
    (r.blocker?.kind === 'missing-file' &&
      msg.match(new RegExp('(?:^|\\s|[`"\'])' + subject + '(?=[`"\',:;.!?\\s]|$)'))?.[1]);
  const p = localPath(file, env.cwd);
  if (
    p &&
    /(?:^|\/)(?:\.env(?:\.|$)|\.ssh(?:\/|$)|auth\.json$|credentials?(?:\.|\/|$)|.*\.(?:pem|p12|key)$)/i.test(
      p,
    )
  )
    return { pause: true, reason: 'Sensitive input needs user review: ' + msg };
  // A typed decision or uncertain external effect takes precedence over
  // incidental file names and request verbs in the operator-facing text.
  const kind = r.blocker?.kind;
  if (env.webOnly || ['decision', 'uncertain-effect'].includes(kind) || !missing || !p)
    return { pause: true, kind, reason: 'User input needed (agent report): ' + msg };
  if (env.missing?.has(p)) return { pause: true, reason: 'Missing file observed: ' + p + '. ' + msg };
  if (s.triage)
    return {
      pause: true,
      reason: 'Unconfirmed missing-file claim after one inspection turn: ' + p + '. ' + msg,
    };
  s.triage = p;
  return {
    pause: false,
    reason:
      'Inspect ' +
      p +
      ' with read before requesting it. If present, continue the task; if absent, report the observed error. Do not seek external access.',
  };
}
