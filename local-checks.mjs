import path from 'node:path';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { localPath } from './execution.mjs';
import { version } from './evidence.mjs';
import { probeCall, canvasProbe } from './visual.mjs';
import { workspaceOutput } from './boundary.mjs';

// Code mode is only a transport: a single literal call, never eval. Pi models
// often write {url:"..."}; quote identifier keys, never expressions or values.
export function browserCall(e) {
  let name = e.toolName,
    args = e.input || {};
  if (name === 'codemode') {
    // A model may store the one result before returning it. Match the
    // entire statement pair and the same identifier; still parse only JSON.
    const assigned =
      /^\s*const\s+([a-zA-Z_]\w*)\s*=\s*await (tools\.mcp__chrome(?:_devtools)?__\w+\(\{[\s\S]*\}\));\s*return[ \t]+\1;?\s*$/.exec(
        args.code,
      );
    const m = /^\s*return await tools\.(mcp__chrome(?:_devtools)?__\w+)\((\{[\s\S]*\})\);?\s*$/.exec(
      assigned ? 'return await ' + assigned[2] : args.code,
    );
    if (!m) return null;
    try {
      // Compatibility for the exact fixed literal only. No template
      // interpolation, escapes, trailing code or general JS parsing.
      const literal = m[2].match(/^\{\s*"pageId"\s*:\s*([1-9]\d*)\s*,\s*"function"\s*:\s*`([^`]*)`\s*\}$/);
      if (literal && literal[2] === canvasProbe && m[1].endsWith('__evaluate_script'))
        return {
          name: m[1],
          op: 'evaluate_script',
          args: { pageId: Number(literal[1]), function: canvasProbe },
        };
      args = JSON.parse(
        m[2].replace(/"(?:[^"\\]|\\.)*"|([{,]\s*)([a-zA-Z]\w*)\s*:/g, (token, before, key) =>
          key ? `${before}"${key}":` : token,
        ),
      );
      name = m[1];
    } catch {
      return null;
    }
  }
  const m = /^mcp__chrome(?:_devtools)?__(\w+)$/.exec(name);
  return m ? { name, op: m[1], args } : null;
}
function htmlFile(raw, cwd) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'file:' || u.host || u.search || u.hash || !/\.html?$/i.test(u.pathname)) return;
    const file = localPath(fileURLToPath(u), cwd);
    if (file && version(file, cwd)) return file;
  } catch {}
}
// Chrome can replace the suffix, notably default WebP for a PNG name.
// Prove absence of every possible destination *before* allowing the call.
export function shotTargets(args, cwd) {
  const p = args?.filePath;
  if (typeof p !== 'string' || !path.isAbsolute(p) || !/^.+\.(png|webp|jpe?g)$/i.test(p)) return [];
  const formats = args.format == null ? ['png', 'jpeg', 'webp'] : [args.format];
  if (!formats.every((f) => ['png', 'jpeg', 'webp'].includes(f))) return [];
  const list = [...new Set([p, ...formats.map((f) => p.replace(/\.[^.]+$/, '.' + f))])];
  return list.every((file) => workspaceOutput(file, cwd) && newWorkspaceFile(file, cwd)) ? list : [];
}
export function savedShot(targets, e, cwd) {
  if (!targets?.length || e.isError) return;
  const body = (e.content || []).map((x) => x.text || '').join('\n');
  const reported = [...body.matchAll(/^\s*Saved screenshot to (.+?)\.?\s*$/gm)];
  if (reported.length > 1 || (!reported.length && /saved screenshot to/i.test(body))) return;
  const actual = reported[0]?.[1] || targets[0];
  if (
    !targets.includes(actual) ||
    !workspaceOutput(actual, cwd) ||
    targets.some((p) => p !== actual && fs.existsSync(p))
  )
    return;
  const file = localPath(actual, cwd);
  return file && version(file, cwd) ? file : undefined;
}
// A recovered project may use a NEW workspace page. Forget that grant when
// the loaded file has changed; a stale tab cannot measure the new bytes.
export function localBrowserAllowed(call, pages, cwd) {
  if (!call) return false;
  const { op, args: a } = call;
  if (op === 'new_page')
    return (
      typeof a.url === 'string' &&
      !!htmlFile(a.url, cwd) &&
      Object.keys(a).every((k) => ['url', 'timeout'].includes(k))
    );
  const page = pages.get(a.pageId);
  if (
    !page ||
    (page.file && (version(page.file, cwd) !== page.version || !call.name.startsWith(page.namespace)))
  )
    return false;
  if (probeCall(call)) return !!page.file && !!page.version;
  const keys = {
    take_snapshot: ['verbose'],
    list_console_messages: ['pageSize', 'pageIdx', 'types'],
    click: ['uid'],
    press_key: ['key'],
    wait_for: ['text', 'timeout', 'visible'],
    take_screenshot: ['filePath', 'format', 'quality', 'fullPage', 'uid'],
  }[op];
  if (!Array.isArray(keys) || !Object.keys(a).every((k) => k === 'pageId' || keys.includes(k))) return false;
  if (op === 'take_screenshot' && a.filePath != null) return shotTargets(a, cwd).length > 0;
  return true;
}
export function trackLocalPage(call, e, pages, cwd) {
  if (call?.op !== 'new_page' || e.isError || !localBrowserAllowed(call, pages, cwd)) return;
  const text = (e.content || [])
    .map((x) => x.text || '')
    .join('\n')
    .replaceAll('\\n', '\n');
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+):\s+(?:.*?\((file:\/\/[^)]+)\)|(file:\/\/\S+)) \[selected\]/.exec(line);
    if (m && (m[2] || m[3]) === call.args.url) {
      const file = htmlFile(call.args.url, cwd);
      const stamp = file && version(file, cwd);
      if (stamp) {
        pages.set(+m[1], { file, version: stamp, namespace: call.name.slice(0, -call.op.length) });
        return +m[1];
      }
    }
  }
}
export function newWorkspaceFile(raw, cwd) {
  try {
    if (!localPath(raw, cwd)) return false;
    const p = path.resolve(cwd, raw);
    if (!localPath(path.join(fs.realpathSync(path.dirname(p)), path.basename(p)), fs.realpathSync(cwd)))
      return false;
    return !fs.lstatSync(p, { throwIfNoEntry: false });
  } catch {
    return false;
  }
}
export const captureName = 'loop_capture';
// Only generate a basename. Directory/prefix come from the current criterion,
// never from a tool argument. The child still passes normal policy and journal.
export function capturePath(cwd, prefix, scene) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(scene) || !/^(?:[\w-]+\/)?[\w-]*$/.test(prefix)) return;
  const base = path.join(cwd, prefix + scene);
  for (const suffix of ['', '-' + randomUUID().slice(0, 12)]) {
    const filePath = base + suffix + '.png';
    if (shotTargets({ filePath, format: 'png' }, cwd).length) return filePath;
  }
}
export function captureTool(active) {
  return {
    name: captureName,
    label: 'Capture workspace view',
    description:
      'Save a new PNG on the scoped tab using a short scene label. Returns the path for image review.',
    defaultActive: false,
    exposure: 'model-only',
    executionMode: 'sequential',
    parameters: {
      type: 'object',
      properties: {
        pageId: { type: 'integer', minimum: 1 },
        scene: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$' },
      },
      required: ['pageId', 'scene'],
      additionalProperties: false,
    },
    async execute(id, { pageId, scene }, signal, _update, ctx) {
      const { s, turn } = active(),
        page = turn?.localPages.get(pageId),
        name = page?.namespace + 'take_screenshot';
      const reply = (text) => ({ content: [{ type: 'text', text }], details: {} });
      if (
        !turn?.capture ||
        !id ||
        turn.captureCall !== id ||
        !page?.session ||
        page.task !== turn.task ||
        turn.version !== (s.goalVersion || 0) ||
        turn.cutout ||
        turn.proposal ||
        signal?.aborted ||
        !ctx.tools.some((t) => t.name === name)
      )
        return reply('No active scoped screenshot check on that tab.');
      delete turn.captureCall;
      const filePath = capturePath(ctx.cwd, turn.capture.prefix || '', scene);
      if (!filePath)
        return reply(
          'No safe destination. Check the requested workspace directory and use a simple scene label.',
        );
      const { isError, result } = await ctx.executeTool(
        name,
        { pageId, filePath, format: 'png' },
        { signal },
      );
      const path = turn.shot?.saved;
      return reply(
        !isError && path
          ? `Saved ${path}. Read that image for review before citing it.`
          : 'Capture not confirmed. ' +
              (result.content.find((x) => x.type === 'text')?.text || '').slice(0, 200),
      );
    },
  };
}
export function candidateLogs(cwd) {
  try {
    return fs
      .readdirSync(path.join(cwd, 'tests'), { withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith('.log'))
      .map((f) => ['tests/' + f.name, fs.statSync(path.join(cwd, 'tests', f.name)).mtimeMs])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map((x) => x[0]);
  } catch {
    return [];
  }
}
