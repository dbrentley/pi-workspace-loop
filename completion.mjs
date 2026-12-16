// Mechanical checks for explicit carry-over and a few checkable numerical
// contracts. Never use a lexical match to award a pass or expand scope.
import { sample } from './calculation.mjs';
const deferred =
  /\b(?:TBD|TODO|FIXME|to be (?:determined|decided|defined|filled in|implemented|tuned)|(?:still |remain(?:s)? )?(?:provisional|unfinished|unimplemented)|(?:remain(?:s)?|left) (?:to (?:finish|implement|complete|resolve|tune|decide)|for (?:implementation|later|the implementer))|(?:defer(?:red|ring)?|postpone[ds]?|leave|left)\b.{0,65}\b(?:later|implementation|follow[- ]?up|next (?:phase|release|pass)|future work)|(?:implementer|developer|coder) (?:must|will|should) (?:choose|decide|tune|define|fill in)|(?:required|mandatory) .{0,50}(?:not yet (?:done|implemented)|still (?:pending|missing)))\b/i;
const excluded =
  /\b(?:non-goals?|out of scope|optional (?:enhancement|follow-up|extension|improvement|polish)|previously (?:deferred|provisional)|no (?:remaining |required )?(?:unfinished|provisional|deferred|TODOs?|TBDs?|unimplemented)|not (?:deferred|provisional)|user (?:explicitly )?(?:deferred|postponed)|(?:removed|resolved|replaced|completed|fixed) (?:all |the |prior |remaining )*(?:TODOs?|TBDs?|provisional|unfinished|deferred))\b/i;
export function outstanding(text) {
  return text.split('\n').some((line) =>
    line.split(/(?<=[.!?;])\s+/).some((part) => {
      const statement = part
        .replace(/`[^`]+`/g, '')
        .replace(
          /\b(?:todo (?:list|item|app|entry|task|manager|service|record|store|view|title|creation|page|filter|button|model|api|route)s?|todos|todo\.\w+|provisional (?:hold|state|authorization|booking|record|transaction|status)|unfinished (?:task|job|order|item|transaction|upload|request)s?)\b/gi,
          '',
        );
      return deferred.test(statement) && !excluded.test(statement);
    }),
  );
}
function linesOf(body) {
  const rows = [];
  let skip = 0,
    fence = false;
  for (const [i, raw] of body.split('\n').entries()) {
    if (/^\s*(?:```|~~~)/.test(raw)) {
      fence = !fence;
      continue;
    }
    if (fence || /^\s*>/.test(raw)) continue;
    const heading = raw.match(/^(#+)\s+(.+)/);
    if (heading) {
      if (heading[1].length <= skip) skip = 0;
      if (
        !skip &&
        /^(?:out of scope|non[- ]goals|sources|references|discovery notes|future work|optional extensions|change ?log|subjective playtest|rejected alternatives)\b/i.test(
          heading[2],
        )
      )
        skip = heading[1].length;
      continue;
    }
    if (!skip && raw.trim()) {
      const prior = rows.at(-1);
      if (
        prior &&
        prior.end === i &&
        !/[.!?]$/.test(prior.text) &&
        !/^\s*(?:\||[-*+]\s|\d+[.)]\s)/.test(raw) &&
        !prior.text.startsWith('|') &&
        prior.text.length + raw.length < 4096
      ) {
        prior.text += ' ' + raw.trim();
        prior.end = i + 1;
      } else rows.push({ line: i + 1, end: i + 1, text: raw.trim() });
    }
  }
  return rows;
}
// Only interpret an unambiguous table: explicit sample size and population,
// count in column one, k -> reward in column two and a return column.
function distributionChecks(rows, body, add) {
  if (!/without replacement|hypergeometric/i.test(body) || !/^\|[^\n|]+\|[^\n|]+\|[^\n|]*return/im.test(body))
    return;
  const shapes = [
    ...body.matchAll(
      /\b(\d{1,3})[- ]of[- ](\d{1,4})\s+(?:hypergeometric|draw|sample|sampling|without replacement)\b/gi,
    ),
  ].filter((m) => +m[1] < +m[2]);
  if (!shapes.length || new Set(shapes.map((m) => m[1] + '/' + m[2])).size !== 1) return;
  const [, draws, n] = shapes[0].map(Number);
  const constraint =
    /\b(?:within|passes at|must (?:be|lie)(?: within)?|target(?: return)?[: ]*)[\s*`]*(\d+(?:\.\d+)?)%?\s*[-–—]\s*(\d+(?:\.\d+)?)%/i;
  const criteria = rows.find((x) => /return|expected value/i.test(x.text) && constraint.test(x.text));
  const band = criteria?.text.match(constraint);
  const mc = rows.find((x) => /monte carlo/i.test(x.text) && /±/.test(x.text));
  const trials = Number(mc?.text.match(/([\d,]+)\s+(?:rounds|trials|samples)/i)?.[1].replaceAll(',', ''));
  const tol = Number(mc?.text.match(/±\s*(\d+(?:\.\d+)?)\s*(?:percentage point|pp)/i)?.[1]);
  const outside = [],
    wrong = [],
    noisy = [];
  for (const row of rows) {
    const m = row.text.match(/^\|\s*(\d{1,2})\s*\|([^|]+)\|\s*([^|]*)\|?$/);
    if (!m || +m[1] > 64) continue;
    const pairs = m[2].split(',').map((x) => x.trim().match(/^(\d+)\s*(?:→|->)\s*(\d+(?:\.\d+)?)$/));
    if (!pairs.every((x) => x && +x[1] <= +m[1]) || new Set(pairs.map((x) => +x[1])).size !== pairs.length)
      continue;
    const rewards = Array(+m[1] + 1).fill(0);
    for (const [, k, v] of pairs) rewards[+k] = +v;
    let stats;
    try {
      stats = sample(n, draws, trials || 1, rewards);
    } catch {
      continue;
    }
    const pct = 100 * stats.mean,
      label = `${m[1]}: ${pct.toFixed(2)}%`;
    if (band && (pct < +band[1] - 1e-8 || pct > +band[2] + 1e-8)) outside.push(label);
    const printed = m[3].trim().match(/^(\d+)(?:\.(\d+))?%$/);
    if (printed && Math.abs(pct - parseFloat(printed[0])) > 0.5 * 10 ** -(printed[2]?.length || 0) + 1e-8)
      wrong.push(label);
    if (trials && tol && 100 * stats.standardError > tol)
      noisy.push(`${m[1]}: ${(100 * stats.standardError).toFixed(2)}pp`);
  }
  if (outside.length)
    add(
      criteria,
      'Outside declared return band (row: calculated): ' +
        outside.slice(0, 12).join(', ') +
        '. Finish all rows now.',
    );
  if (wrong.length)
    add(
      rows.find((x) => /^\|\s*\d+/.test(x.text)),
      'Recalculate reported returns: ' + wrong.slice(0, 12).join(', '),
    );
  if (noisy.length && /\bmust\b/i.test(mc.text))
    add(
      mc,
      'Simulation tolerance below one standard error for independent trials (' +
        noisy.slice(0, 8).join(', ') +
        '). Use exact deterministic checks; justify sampling uncertainty separately.',
    );
}
export function designFindings(body, goal = '') {
  const rows = linesOf(body),
    text = rows.map((x) => x.text).join('\n'),
    issues = [];
  const add = (row, message) => {
    if (row) issues.push({ line: row.line, message });
  };
  const unfinished = rows.filter((x) =>
    outstanding(
      x.text
        .replace(/\b(?:were|was) provisional\b/gi, 'were preliminary')
        .replace(/\b(?:old|previous|original) provisional (?:values|rows|figures)\b/gi, 'historical values')
        .replace(/\bprovisional\b(?=[^()]{0,80}\) is now (?:closed|resolved|settled|fixed))/gi, 'historical'),
    ),
  );
  if (
    unfinished.length &&
    !/\b(?:rough draft only|leave .{0,50}(?:open|undecided|provisional)|placeholders? (?:allowed|only))\b/i.test(
      goal,
    )
  )
    add(
      unfinished[0],
      'Finish outstanding in-scope decisions and values now, not during implementation. Check lines ' +
        unfinished
          .slice(0, 8)
          .map((x) => x.line)
          .join(', ') +
        '.',
    );
  if (
    /\b(?:shared|same|common|one|single) (?:draw|sample|random event)\b/i.test(text) &&
    /\b(?:identical (?:cards|picks|selections|inputs)|copy.{0,18}all)\b/i.test(text)
  ) {
    const claim = rows.find(
      (x) =>
        /\b(?:(?:chance|probability) (?:that )?|P\s*\(\s*)at least one\b/i.test(x.text) &&
        /\d/.test(x.text) &&
        !/(?:independent|correlat|overlap|identical|copied)/i.test(x.text),
    );
    add(
      claim,
      'Shared outcomes: identical selections win together. Separate copied, overlapping and independently randomized cases for any-win and rare-event frequencies.',
    );
  }
  if (/fractional|integer tenths|decimal place/i.test(text))
    add(
      rows.find((x) =>
        /(?:deduction|debit|subtract).{0,70}(?:never|cannot|can.t) leave (?:a )?(?:decimal|fractional) (?:remainder|residue)/i.test(
          x.text,
        ),
      ),
      'A whole-unit debit preserves any existing fractional remainder. Test a non-integer starting balance.',
    );
  distributionChecks(rows, text, add);
  return issues;
}
export const findingSummary = (issues) =>
  issues
    .map((x) => `L${x.line}: ${x.message}`)
    .join(' ')
    .slice(0, 1450);
