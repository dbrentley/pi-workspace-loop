// A single, bounded measurement, not a general JS or selector permission.
// No user-supplied source, paths, parameters, page controls or pixel export.
export const canvasProbe = `()=>{let total=0;const rows=[];for(const c of document.querySelectorAll('canvas')){if(!c.getClientRects().length)continue;const {width:w,height:h}=c;if(!w||!h||rows.length>=128||(total+=w*h)>8000000)throw Error('canvas bounds');const a=c.getContext('2d').getImageData(0,0,w,h).data;let varied=false;for(let i=4;i<a.length;i+=4)if(a[i+3]!==a[3]||a[i+3]&&(a[i]!==a[0]||a[i+1]!==a[1]||a[i+2]!==a[2])){varied=true;break}rows.push([c.id.slice(0,80),w,h,varied])}return {canvasPixels:rows}}`;

// Feed the fixed function through Pi's normal child validation, permission
// hooks and receipt path. The parent never supplies an independent observation.
export const pixelName = 'loop_pixels';
export function pixelTool(active) {
  return {
    name: pixelName,
    label: 'Inspect rendered canvases',
    description: 'Measure visible 2D canvases on the scoped workspace tab. Call alone, with only its pageId.',
    defaultActive: false,
    exposure: 'model-only',
    executionMode: 'sequential',
    parameters: {
      type: 'object',
      properties: { pageId: { type: 'integer', minimum: 1 } },
      required: ['pageId'],
      additionalProperties: false,
    },
    async execute(id, { pageId }, signal, _update, ctx) {
      const { s, turn } = active();
      const page = turn?.localPages.get(pageId);
      const name = page?.namespace + 'evaluate_script';
      const fail = (text) => ({ content: [{ type: 'text', text }], details: {} });
      if (
        !turn?.pixels ||
        !page?.version ||
        !id ||
        id !== turn.pixelCall ||
        turn.version !== (s.goalVersion || 0) ||
        turn.cutout ||
        turn.proposal ||
        signal?.aborted
      )
        return fail('Use the current workspace page during the active pixel check only.');
      delete turn.pixelCall;
      if (!ctx.tools.some((t) => t.name === name))
        return fail('The browser measurement is not available through Pi. Do not bypass tool restrictions.');
      const { result, isError } = await ctx.executeTool(name, { pageId, function: canvasProbe }, { signal });
      if (isError)
        return fail(
          'No pixel evidence: ' +
            (result.content.find((x) => x.type === 'text')?.text || 'browser check failed').slice(0, 280),
        );
      return { content: result.content, details: {} };
    },
  };
}

export function visualChecks(t) {
  const text = [t.outcome, t.requirement, t.acceptance].join('\n');
  const checks = [];
  const clauses = text
    .split(/[;\n]|(?<=[.!?])\s+/)
    .filter(
      (x) => !/\b(?:no|without|skip|do not|don't)\b[^.;]*\b(?:screenshots?|pixel[- ]?check\w*)/i.test(x),
    );
  const shots = clauses.find(
    (x) =>
      /\b(?:screenshots?|screen captures?|shots\/ images)\b/i.test(x) &&
      /\b(?:new|capture|take|save|review\w*|inspect\w*|visual|collect|deliver|generate|produce|provide|verify)\b/i.test(
        x,
      ),
  );
  if (shots) {
    const prefix = text.match(/\b([\w-]+\/)\s*images?\s*\(([\w-]+)\*\)/i);
    // Only count an explicit enumeration. The model still has to compare
    // the requested scenes; different file names do not prove different views.
    const views = clauses.map((x) => x.match(/\bcovering\s+(.+)$/i)?.[1]).find((x) => x?.includes(','));
    const count = views
      ?.split(/,\s*(?:and\s+)?/i)
      .reduce((n, x) => n + (/\bbefore and after\b/i.test(x) ? 2 : 1), 0);
    const quantity = text.match(/\b(\d{1,2}) (?:screenshots|screen captures)\b/i);
    const minimum =
      Number(quantity?.[1]) || count || (/\b(?:screenshots|captures|images)\b/i.test(shots) ? 2 : 1);
    const existing =
      /\b(?:supplied|provided|existing|attached|original) (?:screenshots?|screen captures?)\b/i.test(text) &&
      !/\b(?:new|take|capture|generate|produce|save)\b/i.test(shots);
    checks.push({
      kind: 'screenshot',
      minimum,
      ...(existing ? { existing: true } : {}),
      ...(prefix ? { prefix: prefix[1] + prefix[2] } : {}),
    });
  }
  if (
    clauses.some(
      (x) =>
        /\bcanvas(?:es)?\b/i.test(x) &&
        /\bpixel[- ]?(?:check|inspect|test)\w*|\b(?:check|inspect|test)\w*\b.{0,48}\bpixels?\b/i.test(x),
    )
  )
    checks.push({
      kind: 'pixels',
      minimum:
        Number(text.match(/\b(?:all|each of the) (\d+) (?:rows|canvases|previews)/i)?.[1]) ||
        (/\b(?:every|each|all)\b[^.;\n]{0,70}\b(?:rows?|canvases|previews?)\b/i.test(text) ? 2 : 1),
    });
  return checks;
}

export function probeCall(call) {
  const a = call?.args;
  return (
    call?.op === 'evaluate_script' &&
    a.function === canvasProbe &&
    Number.isSafeInteger(a.pageId) &&
    Object.keys(a).length === 2
  );
}

// Chrome returns JSON, sometimes inside its single fenced script-result block.
export function pixelRows(body) {
  try {
    const text = body.trim().replace(/^(?:Script ran on page and returned:|Script result:)\s*/i, '');
    const rows = JSON.parse(text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/)?.[1] ?? text).canvasPixels;
    if (
      Array.isArray(rows) &&
      rows.length &&
      rows.length <= 128 &&
      rows.every(
        (r) =>
          Array.isArray(r) &&
          r.length === 4 &&
          typeof r[0] === 'string' &&
          r.slice(1, 3).every((n) => Number.isSafeInteger(n) && n > 0) &&
          r[3] === true,
      )
    )
      return rows.length;
  } catch {}
  return 0;
}

export function probeRestricted(s, t) {
  return /\b(?:do not|don't|no|never|without|avoid) (?:use |run |execute )?(?:any )?(?:inline |page |browser |custom )?(?:javascript|evaluate_script|scripts?)\b/i.test(
    [...(s.effectiveClauses || [s.goal]), t.requirement, t.acceptance].join('\n'),
  );
}
export function visualGuide(s, t, checks) {
  const shot = checks.find((c) => c.kind === 'screenshot');
  return [
    shot?.existing
      ? 'Read the supplied screenshots individually and cite the image receipts. Never replace the originals.'
      : shot &&
        `Use scoped take_screenshot with explicit format:"png" and a NEW absolute .png workspace filePath for each required view${shot.prefix ? ' under ' + shot.prefix + '*' : ''}. Capture every state first, then read one image per response with read and cite the image IDs. Compare actual visuals at the requested scale. Never cite a driver, title screen or log instead. Reuse current reviewed files, not older filenames from the transcript.`,
    checks.some((c) => c.kind === 'pixels') &&
      (probeRestricted(s, t)
        ? 'The current instruction excludes the canvas measurement. Report the unsupported pixel requirement; do not run page scripts.'
        : `Show all requested previews together. One scoped measurement covers multiple rows. The minimum is a row count, not a number of receipts. Do not count unrelated background canvases. Check IDs and dimensions against every required row; nonuniform pixels alone do not prove appearance or completeness.`),
  ]
    .filter(Boolean)
    .join('\n');
}
