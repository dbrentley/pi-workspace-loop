import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { localPath } from './execution.mjs';
import { version } from './evidence.mjs';
import { probeCall } from './visual.mjs';

// Code mode is only a transport: a single literal call, never eval. Pi models
// often write {url:"..."}; quote identifier keys, never expressions or values.
export function browserCall(e) {
  let name = e.toolName,
    args = e.input || {};
  if (name === 'codemode') {
    const m = /^\s*return await tools\.(mcp__chrome(?:_devtools)?__\w+)\((\{[\s\S]*\})\);?\s*$/.exec(
      args.code,
    );
    if (!m) return null;
    try {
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
  if (op === 'take_screenshot' && a.filePath) {
    try {
      const p = path.resolve(cwd, a.filePath);
      return (
        !fs.existsSync(p) &&
        /\.(png|webp|jpe?g)$/i.test(p) &&
        !!localPath(path.join(fs.realpathSync(path.dirname(p)), path.basename(p)), fs.realpathSync(cwd))
      );
    } catch {
      return false;
    }
  }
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
