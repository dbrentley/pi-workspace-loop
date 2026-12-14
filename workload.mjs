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
export function telemetry(body, input, method = '') {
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
    // A single-character dashboard can supply a saved profile. Never join
    // a host flag, assignment or other character with a runtime.
    if (/^mcp__\w+__(?:mainframe_)?(?:list_characters|get_dashboard)$/.test(method)) {
      if (!Array.isArray(data.characters)) return;
      if (
        data.characters.length !== 1 ||
        data.online !== true ||
        data.offline ||
        data.mock ||
        data.simulated ||
        data.live === false ||
        data.mode ||
        data.environment ||
        data.duplicate ||
        data.disabled ||
        data.blocked ||
        data.stopped ||
        Object.keys(data).some((k) =>
          /^(?:account|owner|server|character|runtime|running|active|status|state|code_?running|(?:active_?)?script(?:_?name)?|worker|runner|instances)$/i.test(
            k,
          ),
        )
      )
        return;
      const row = data.characters[0];
      if (
        !row ||
        typeof row.character !== 'string' ||
        row.characters != null ||
        row.content != null ||
        (row.profile?.name && row.profile.name !== row.character) ||
        row.profile?.online === false
      )
        return;
      const parsed = telemetry(JSON.stringify(row), input);
      if (parsed) return { ...parsed, listed: true };
      return;
    }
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
    /(?:^|_)(?:bridge|mock|fixture|saved|simulation)(?:_|$)/i.test(r.kind.split('__').at(-1)) ||
    !/^mcp__\w+__\w*(?:status|runtime|worker|runner|script|job|service|daemon|process|telemetry|character|xp|dashboard)\w*$/i.test(
      r.kind,
    )
  )
    return false;
  if (/dashboard/i.test(r.kind.split('__').at(-1)) && !r.telemetry.listed && !r.telemetry.listRuntime)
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
const activeValue = (v) => v === true || (typeof v === 'string' && /^(running|active)$/i.test(v));
function stateOf(c, r) {
  if (!liveReading(r, c.character)) return;
  const { data, owner } = r.telemetry;
  if (
    r.telemetry.listed &&
    (!c.character || data.online !== true || !data.runtime || typeof data.runtime !== 'object')
  )
    return;
  const fields = [
    'script',
    'scriptName',
    'script_name',
    'active_script',
    'active_script_name',
    'activeScript',
    'activeScriptName',
    'worker',
    'runner',
    'service',
    'job',
    'daemon',
    'process',
  ].filter((k) => data[k] != null);
  // A runtime envelope can prove an active identity, not inactivity. Require
  // its own name AND state; never combine a saved assignment with a host flag.
  if (data.runtime && typeof data.runtime === 'object') {
    const inner = data.runtime;
    if (
      fields.length ||
      Array.isArray(inner) ||
      inner.runtime != null ||
      inner.success === false ||
      inner.error ||
      inner.isError ||
      inner.content != null ||
      data.online !== true ||
      ['character', 'account', 'server', 'owner'].some((k) => inner[k] != null && inner[k] !== data[k]) ||
      [data.running, data.active, data.state, data.status, data.code_running, data.codeRunning].some(
        (v) => v != null && !activeValue(v),
      ) ||
      data.stopped ||
      data.blocked ||
      data.disabled ||
      data.duplicate ||
      (data.instances != null && data.instances !== 1)
    )
      return;
    const named = stateOf(c, {
      ...r,
      telemetry: { data: { ...inner, character: data.character }, owner, listRuntime: r.telemetry.listed },
    });
    return named?.active ? named : undefined;
  }
  const name = data[fields[0]];
  if (fields.length !== 1 || typeof name !== 'string' || !name.trim()) return;
  const activeScript = fields[0].startsWith('active');
  if ((activeScript ? 'script' : fields[0].replace(/_?name$/i, '')) !== c.type) return;
  const words = tokens(name.replace(/\.(?:[cm]?js|ts|py|sh|rb)$/i, ''));
  if (words.at(-1) === c.type) words.pop();
  if (!words.length || (c.subject && words.join(' ') !== c.subject)) return;
  const states = [
    data.running,
    data.active,
    data.status,
    data.state,
    data.code_running,
    data.codeRunning,
  ].filter((x) => x != null);
  if (!states.length || data.stopped || data.blocked || data.disabled || data.duplicate) return;
  const active = states.every(activeValue);
  if (
    !active &&
    !states.every((v) => v === false || (typeof v === 'string' && /^(stopped|inactive)$/i.test(v)))
  )
    return;
  if (activeScript && !active) return;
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
// Status discovery is advice, never permission. A negative identity result
// applies to the earlier observation, not permanently to the live endpoint.
export function statusRoutes(tools, task, revision) {
  const gap = task.identityGap?.revision === revision ? task.identityGap : null;
  const used = new Set(gap?.methods || []);
  const direct = [],
    other = [],
    refresh = [];
  for (const { name, annotations: a } of tools) {
    if (a?.readOnlyHint !== true || a.destructiveHint || !/^mcp__\w+__\w+$/.test(name)) continue;
    const method = name.split('__').at(-1);
    if (
      !/(?:status|runtime|worker|runner|script|service|process|telemetry|character|dashboard)/i.test(
        method,
      ) ||
      /(?:start|reload|deploy|eval|bridge|update|stop|delete|save|write|restart|launch|change|disconnect)/i.test(
        method,
      )
    )
      continue;
    const live =
      /(?:^|_)(?:runtime|(?:code|runner|script|process|worker|service|job)_status|active_(?:script|runner)|running_(?:script|worker))(?:_|$)/i.test(
        method,
      );
    if (used.has(name)) {
      if (live && gap?.attempt === 0) refresh.push(name);
    } else (live ? direct : other).push(name);
  }
  return { statusTools: [...refresh, ...direct, ...other].slice(0, 12), refreshTools: refresh.slice(0, 4) };
}
// Only an advisory route record. No raw query, character or service data
// persists. Count a missing identity, not changing uptime or report prose.
export function identityGap(s, t, c, seen) {
  if (!c?.preflight || !c.subject) return;
  const observations = seen.filter((r) => liveReading(r, c.character));
  if (!observations.length || observations.some((r) => stateOf(c, r))) return;
  const revision = s.goalVersion || 0;
  const previous = t.identityGap?.revision === revision ? t.identityGap : null;
  const methods = [...new Set([...(previous?.methods || []), ...observations.map((r) => r.kind)])].slice(-8);
  const nullRuntime = observations.filter(
    (r) => r.telemetry.listed && r.telemetry.data.runtime === null,
  ).length;
  const unnamed = observations.some(
    (r) =>
      !r.telemetry.listed &&
      (r.telemetry.data.code_running === true || r.telemetry.data.codeRunning === true),
  );
  const detail = [
    nullRuntime &&
      `Account checks with runtime: null: ${nullRuntime}. This does not show that the browser runner is stopped.`,
    unnamed && 'CODE reported running without a confirmed matching script.',
  ]
    .filter(Boolean)
    .join(' ');
  return { revision, methods, attempt: (previous?.attempt || 0) + 1, ...(detail ? { detail } : {}) };
}
// Saved profile readings are useful to the operator, but have no role in
// witness(), checkedStart() or live XP evidence. Compare only the same query,
// subject and revision, never subtract XP across a level change.
export function profileReading(t, c, r, revision) {
  if (!c?.character || !liveReading(r, true)) return;
  const { data, owner } = r.telemetry;
  const p = data.profile;
  if (
    !p ||
    p.name !== data.character ||
    !Number.isSafeInteger(p.level) ||
    p.level < 1 ||
    !Number.isSafeInteger(p.xp) ||
    p.xp < 0
  )
    return;
  const key = hash(JSON.stringify([revision, r.invocation, owner, data.character_id, p.server]));
  const history = (t.profileHistory || []).filter((x) => x.revision === revision);
  const channel =
    history.find((x) => x.key === key) || (t.profileReadings?.key === key ? t.profileReadings : undefined);
  const previous = channel?.samples || [];
  if (previous.at(-1)?.level === p.level && previous.at(-1)?.xp === p.xp) return;
  t.profileReadings = {
    key,
    revision,
    samples: [...previous.slice(-1), { level: p.level, xp: p.xp, id: r.digest }],
  };
  t.profileHistory = [...history.filter((x) => x.key !== key), t.profileReadings].slice(-4);
}
export function profileLine(t, revision) {
  const readings = t?.profileReadings;
  if (!readings || readings.revision !== revision) return '';
  return (
    'Saved profile: ' +
    readings.samples.map((x) => `level ${x.level}, ${x.xp} XP [${x.id}]`).join(' → ') +
    '. Not live XP or runner identity.'
  );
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
