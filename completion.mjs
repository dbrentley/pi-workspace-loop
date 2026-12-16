// The controller can recognize explicit open work. It cannot infer an
// application's semantics from a column heading or a domain noun. Separate
// blocking admissions from prompts to independently check risky claims.
const admission =
  /\b(?:to be (?:determined|decided|defined|filled in|implemented|tuned)|(?:still|remains?|is|are|left) (?:still )?(?:provisional|unfinished|unimplemented|incomplete|unresolved)\b|(?:remain(?:s)?|left) (?:to (?:finish|implement|complete|resolve|tune|decide)|for (?:implementation|later|the implementer))|(?:defer(?:red|ring)?|postpone[ds]?|leave|left)\b.{0,65}\b(?:later|implementation|follow[- ]?up|next (?:phase|release|pass)|future work)|(?:implementer|developer|coder) (?:must|will|should) (?:choose|decide|tune|define|fill in)|(?:required|mandatory) .{0,50}(?:not yet (?:done|implemented)|still (?:pending|missing)))\b/i;
const excluded =
  /\b(?:non-goals?|out of scope|optional|previously (?:deferred|provisional)|no (?:remaining |required )?(?:unfinished|provisional|deferred|TODOs?|TBDs?|unimplemented)|not (?:deferred|provisional)|user (?:explicitly )?(?:deferred|postponed)|(?:removed|resolved|replaced|completed|fixed) (?:all |the |prior |remaining )*(?:TODOs?|TBDs?|provisional|unfinished|deferred))\b/i;
const placeholder =
  /(?:^|[|:=])\s*(?:[-*+]\s+)?(?:TODO|TBD|FIXME|provisional)(?=\s*(?:$|[|:;.!?]))|\b(?:TBD|FIXME)\b/;
export function outstanding(text) {
  return text.split(/\n|(?<=[.!?;])\s+|\s+(?:but|however|whereas)\s+/i).some((part) => {
    const statement = part.replace(/`[^`]+`/g, '').replace(/\*\*/g, '');
    return !excluded.test(statement) && (admission.test(statement) || placeholder.test(statement));
  });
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
        /^(?:out of scope|non[- ]goals|sources|references|discovery notes|future work|optional extensions|change ?log|rejected alternatives)\b/i.test(
          heading[2],
        )
      )
        skip = heading[1].length;
      continue;
    }
    if (skip || !raw.trim()) continue;
    const prior = rows.at(-1);
    if (
      prior?.end === i &&
      !/[.!?]$/.test(prior.text) &&
      !/^\s*(?:\||[-*+]\s|\d+[.)]\s)/.test(raw) &&
      !prior.text.startsWith('|') &&
      prior.text.length + raw.length < 4096
    ) {
      prior.text += ' ' + raw.trim();
      prior.end = i + 1;
    } else rows.push({ line: i + 1, end: i + 1, text: raw.trim() });
  }
  return rows;
}
export function designFindings(body, goal = '') {
  if (
    /\b(?:rough draft only|leave .{0,50}(?:open|undecided|provisional)|placeholders? (?:allowed|only))\b/i.test(
      goal,
    )
  )
    return [];
  const unfinished = linesOf(body).filter((x) => outstanding(x.text));
  if (!unfinished.length) return [];
  return [
    {
      line: unfinished[0].line,
      message:
        'Finish outstanding in-scope decisions and values now. Check lines ' +
        unfinished
          .slice(0, 8)
          .map((x) => x.line)
          .join(', ') +
        '. Keep exclusions and historical examples clearly distinct.',
    },
  ];
}
export const findingSummary = (issues) =>
  issues
    .map((x) => `L${x.line}: ${x.message}`)
    .join(' ')
    .slice(0, 1450);

// Hints are locations, not an interpretation of units or an automatic GAP.
// Numbers may describe anything from service latency to inventory cost.
export function quantitativeReview(body) {
  const rows = linesOf(body).filter(
    ({ text }) =>
      /\d/.test(text) &&
      (/\d\s*(?:%|±|[×÷=→])|±\s*\d/.test(text) || (/^\|/.test(text) && /\d.*\|.*\d/.test(text))),
  );
  if (!rows.length) return '';
  return (
    'Quantitative claims near lines ' +
    rows
      .slice(0, 10)
      .map((r) => r.line)
      .join(', ') +
    '. Recompute consequential examples and table rows independently. Test shared vs independent inputs, units, precision across state changes, extremes and sample uncertainty as relevant. Check whether a correct implementation can reliably pass. Do not assume a defect.'
  );
}
