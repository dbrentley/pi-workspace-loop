// An activation request isn't a question about host status. Recognize direct
// imperatives, not examples in tests or instructions to write an implementation.
import { hash } from './ledger.mjs';
import { clauses, instructions } from './scope.mjs';

const activation =
  /^(?:(?:please|also|now|then|first)\s+)*(start|launch|run)\s+(?:(?:the|a|an|my)\s+)?([\w .-]{0,72}?)\b(worker|service|job|runner|daemon|script)\b/i;
const tokens = (text) => text.toLowerCase().match(/[\p{L}\d]+/gu) || [];
function requested(clause) {
  const m = activation.exec(clause);
  if (!m || /\?/.test(clause) || /\b(?:offline|mock(?:ed)?|simulated|fixture|example)\b/i.test(m[2])) return;
  if (m[1].toLowerCase() === 'run' && !/\b(?:background|live|continuously)\b/i.test(clause)) return;
  const purpose = clause
    .slice(m[0].length)
    .match(
      /^\s+(?:to (?:do )?|for )(?!my |the |a )(.+?)(?=\s+(?:while|during|with|so|without|and)\b|[.,;!]|$)/i,
    )?.[1];
  const subject = tokens(m[2].trim() || purpose || '')
    .filter((x) => !['live', 'background', 'existing'].includes(x))
    .join(' ');
  return { kind: 'running', subject, type: m[3].toLowerCase() };
}
const same = (a, b) => a?.type === b.type && a.subject === b.subject;
function requirements(s, t) {
  const fields = [s.goalAmendments?.[t.operatorRevision - 1], t.outcome, t.requirement, t.acceptance];
  if (s.workflow?.tasks.length === 1) fields.push(s.goal);
  return fields;
}
function characterTarget(fields) {
  return fields.some((x) => /\b(?:my (?:live |online )?|live |online )character\b/i.test(x));
}
export function progressTarget(s, t) {
  const fields = requirements(s, t);
  if (characterTarget(fields)) return 'character';
  if (fields.some((x) => /\b(?:live|online) (?:game|player|xp|experience points?)\b/i.test(x))) return 'live';
}
export function progressClaim(text) {
  return clauses(text)
    .flatMap((x) => x.split(/, |\s+(?:and|but)\s+|\s+without (?:a )?duplicate\b/i))
    .some(
      (x) =>
        !/\b(?:unverified|unknown|unconfirmed|not|no|cannot|without|doesn['’]t|can['’]t)\b/i.test(x) &&
        /\b(?:xp|experience points?)\b.{0,40}\b(?:increas\w*|gain\w*|grow\w*|progress\w*)\b|\b(?:gain\w*|increas\w*) (?:more )?(?:xp|experience points?)\b|\b(?:character|player) (?:is |has been )?(?:actively )?levell?ing\b/i.test(
          x,
        ),
    );
}
export function needsProgress(s, t) {
  return t.criteria?.some((c) => c.kind === 'increase') || requirements(s, t).some(progressClaim);
}
export function workload(s, t) {
  const fields = requirements(s, t);
  const check = fields.flatMap(clauses).map(requested).find(Boolean);
  if (!check) return;
  if (characterTarget(fields)) check.character = true;
  if (
    /\b(?:no duplicate|avoid duplicat\w*|without duplicat\w*|already running|check first|do not (?:duplicate|start (?:a )?second))\b/i.test(
      fields.join(' '),
    )
  )
    check.preflight = true;
  return check;
}

// Never join identity and state across rows, nested configuration, log lines
// or calls. Keep the observation in memory only, and persist only digests.
export function telemetry(body, input) {
  try {
    let data = JSON.parse(body);
    if (data?.content?.length === 1 && data.content[0]?.type === 'text')
      data = JSON.parse(data.content[0].text);
    if (
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      data.success === false ||
      data.error ||
      data.isError
    )
      return;
    const keys = ['character', 'account', 'owner', 'server'];
    if (keys.some((k) => input[k] != null && input[k] !== data[k])) return;
    const owner = hash(JSON.stringify(keys.map((k) => data[k])));
    return { data, owner };
  } catch {}
}
// A local game, log or test can demonstrate offline mechanics, never live gain.
export function liveReading(r, character) {
  if (
    !r?.observed ||
    !r.invocation ||
    !r.telemetry ||
    r.page ||
    !/^mcp__\w+__\w*(?:status|worker|runner|script|job|service|daemon|process|telemetry|character|xp)\w*$/i.test(
      r.kind,
    )
  )
    return false;
  const { data } = r.telemetry;
  if (
    data.online === false ||
    data.live === false ||
    data.simulated ||
    data.mock ||
    data.offline ||
    [data.mode, data.environment].some((v) => /^(?:offline|test|mock|simulation|fixture)$/i.test(v))
  )
    return false;
  return !character || (typeof data.character === 'string' && !!data.character.trim());
}
function stateOf(c, r) {
  if (!liveReading(r, c.character)) return;
  const { data, owner } = r.telemetry;
  const fields = [
    'script',
    'scriptName',
    'script_name',
    'worker',
    'runner',
    'service',
    'job',
    'daemon',
    'process',
  ].filter((k) => data[k] != null);
  const name = data[fields[0]];
  if (fields.length !== 1 || typeof name !== 'string' || !name.trim()) return;
  if (fields[0].replace(/_?name$/i, '') !== c.type) return;
  const words = tokens(name.replace(/\.(?:[cm]?js|ts|py|sh|rb)$/i, ''));
  if (words.at(-1) === c.type) words.pop();
  if (!words.length || (c.subject && words.join(' ') !== c.subject)) return;
  const states = [data.running, data.active, data.status, data.state, data.code_running].filter(
    (x) => x != null,
  );
  if (!states.length || data.stopped || data.blocked || data.disabled || data.duplicate) return;
  const active = states.every((v) => v === true || (typeof v === 'string' && /^(running|active)$/i.test(v)));
  if (
    !active &&
    !states.every((v) => v === false || (typeof v === 'string' && /^(stopped|inactive)$/i.test(v)))
  )
    return;
  if (data.instances != null && data.instances !== Number(active)) return;
  return { active, name, identity: hash(JSON.stringify([r.invocation, name, owner])) };
}
// Two actual observations can have the same content ID. The newest result
// still governs, even when the ID resolved to the first matching receipt.
export const cited = (hits, r) =>
  hits.some((h) => h === r || (r.digest && r.digest === h.digest && r.invocation === h.invocation));
export function witness(c, hits, seen) {
  // A later stopped/unknown reading invalidates an earlier good reading.
  const query = c.invocation || seen.findLast((r) => hits.includes(r) && stateOf(c, r))?.invocation;
  const r = query && seen.findLast((r) => r.observed && r.invocation === query);
  const state = stateOf(c, r);
  if (state?.active && cited(hits, r) && (!c.identity || c.identity === state.identity))
    return { identity: state.identity, invocation: r.invocation, receipts: [r.digest] };
}
export function boundWorkload(t, c) {
  return t.verifiedCriteria?.find(
    (b) =>
      b.kind === 'running' &&
      b.identity &&
      b.invocation &&
      same(b, c) &&
      (!c.character || b.character) &&
      b.receipts?.length === 1 &&
      t.proof?.some((p) => p.id === b.receipts[0] && p.invocation === b.invocation && p.criterion === t.id),
  );
}

// Receipt bodies aren't persisted. Never upgrade a generic outcome or a
// single XP reading into a pair by inspecting the old model's summary.
export function boundProgress(t) {
  return t.verifiedCriteria?.find(
    (b) =>
      b.kind === 'increase' &&
      new Set(b.receipts).size === 2 &&
      b.receipts.every((id) =>
        t.proof?.some(
          (p) =>
            p.id === id &&
            p.criterion === t.id &&
            (b.invocation
              ? p.invocation === b.invocation && b.owner
              : ['browser', 'execution'].includes(p.kind)),
        ),
      ),
  );
}
export function unsupportedStatus(s, t) {
  const check = workload(s, t);
  if (check && !boundWorkload(t, check)) return true;
  if (!needsProgress(s, t)) return false;
  const pair = boundProgress(t),
    target = progressTarget(s, t);
  return !pair || !!(target && (!pair.invocation || target !== pair.target));
}

// Additional precondition only. Normal replay, authority, journal and transport
// gates still apply. An ambiguous result or a different target cannot clear it.
export function checkedStart(s, c, e, seen, invocationId) {
  const r = seen?.findLast((x) => x.observed);
  const state = stateOf(c, r);
  if (!state || state.active || !c.subject) return false;
  const namespace = r.kind.split('__')[1];
  if (!['start', 'launch'].some((op) => e.toolName === `mcp__${namespace}__${op}_${c.type}`)) return false;
  const { [c.type]: target, ...query } = e.input || {};
  if (
    target !== state.name ||
    !Object.entries(query).every(
      ([k, v]) =>
        ['id', 'character', 'account', 'owner', 'server'].includes(k) &&
        ['string', 'number'].includes(typeof v),
    )
  )
    return false;
  if (![query, e.input].some((args) => invocationId(r.kind, args) === r.invocation)) return false;
  const intent = instructions(s);
  const at = intent.findLastIndex((x) => same(requested(x), c));
  return (
    at >= 0 &&
    !intent
      .slice(at + 1)
      .some((x) => /\b(?:do not|don't|never|no longer) (?:start|launch|run|allow)\b/i.test(x))
  );
}
