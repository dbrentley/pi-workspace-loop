// A failed check is not a failed deployment. Release only recorded, bounded verification failures.
// Analysis of Pi's session entries is local/read-only; no snippets or old commands are evaluated.
import {createHash} from 'node:crypto';
import path from 'node:path';
import {existsSync,realpathSync} from 'node:fs';
import {invocation} from './execution.mjs';
import {spawnSync} from 'node:child_process';
import {clean} from './core.mjs';
import {fileURLToPath} from 'node:url';
const digest=v=>createHash('sha256').update(v).digest('hex');
const inside=(p,cwd)=>{const rel=path.relative(cwd,p);return !!rel&&!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep)};
const quote=v=>"'"+v.replaceAll("'","'\\''")+"'";
let available;
export function isolateTest(command,cwd,call=invocation(command,cwd)){
 if(process.platform!=='linux'||!call?.fixture)return null;
 const {args}=call;
 if(available===undefined)available=existsSync('/usr/bin/bwrap')&&spawnSync('/usr/bin/bwrap',['--unshare-all','--die-with-parent','--ro-bind','/usr','/usr','--ro-bind-try','/lib','/lib','--ro-bind-try','/lib64','/lib64','--','/usr/bin/true'],{timeout:1500,stdio:'ignore'}).status===0;
 if(!available)return null;
 const argv=['/usr/bin/bwrap','--unshare-all','--die-with-parent','--new-session','--clearenv','--setenv','PATH','/usr/bin:/bin','--setenv','HOME','/tmp','--ro-bind','/usr','/usr','--ro-bind-try','/lib','/lib','--ro-bind-try','/lib64','/lib64','--proc','/proc','--dev','/dev','--tmpfs','/tmp','--ro-bind',realpathSync(cwd),'/workspace','--ro-bind',realpathSync(process.execPath),'/node','--chdir','/workspace','--','/node',...args];return argv.map(quote).join(' ');
}
// A tiny grammar, not a general-purpose shell safety filter. Anything else is unknown.
export function searchOnly(command) {
  if (
    typeof command !== 'string' ||
    /[\r\n]/.test(command) ||
    /[`$<>]/.test(command.replace(/(?:^|\s)2>\/dev\/null(?=\s|;|\||$)/g, ' '))
  )
    return false;
  const lexer = /\s+|'[^']*'|"[^"\\]*"|&&|[;|]|\\[()]|[\w./+,:=*^-]+/gy;
  const src = command.replace(/(?:^|\s)2>\/dev\/null(?=\s|;|\||$)/g, ' ');
  let i = 0;
  const pieces = [[]];
  let word = false;
  while (i < src.length) {
    lexer.lastIndex = i;
    const m = lexer.exec(src);
    if (!m) return false;
    i = lexer.lastIndex;
    const t = m[0];
    if (/^\s/.test(t)) {
      word = false;
      continue;
    }
    if (['&&', ';', '|'].includes(t)) {
      pieces.push([]);
      word = false;
    } else {
      if (word) return false;
      if (t.includes('*') && !/^['"]/.test(t) && !/^[\w./][\w./-]*\//.test(t)) return false;
      pieces.at(-1).push(t);
      word = true;
    }
  }
  return pieces.every((tokens) => {
    const [cmd, ...rest] = tokens.map((t) => t.replace(/^(['"])(.*)\1$/, '$2'));
    if (cmd === 'cut') return rest.length === 1 && /^-[cb]\d+-\d+$/.test(rest[0]);
    if (cmd === 'sleep') return rest.length === 1 && /^\d{1,3}$/.test(rest[0]);
    if (cmd === 'echo') return rest.every((t) => /^[\w= -]*$/.test(t));
    if (cmd === 'sed')
      return (
        rest.length === 3 && rest[0] === '-n' && /^\d+(?:,\d+)?p$/.test(rest[1]) && /^[\w./-]+$/.test(rest[2])
      );
    if (cmd === 'cd') return rest.length === 1 && /^[\w./-]+$/.test(rest[0]);
    if (cmd === 'sha256sum') return rest.length > 0 && rest.every((a) => /^[\w.][\w./-]*$/.test(a));
    if (!['grep', 'rg', 'head', 'tail', 'wc', 'ls', 'pwd', 'find'].includes(cmd)) return false;
    return rest.every(
      (a) =>
        !a.startsWith('-') ||
        (cmd === 'ls' && a === '-S') ||
        (cmd === 'rg' && ['--hidden', '-g'].includes(a)) ||
        /^(?:-[ncilEFamrh]+|-\d+|-o|-type|-name|-iname|-size|-print|-printf|-maxdepth|--files|--)$/.test(a),
    );
  });
}
function localPage(raw,cwd){try{const u=new URL(raw);return u.protocol==='file:'&&!u.host&&inside(fileURLToPath(u),cwd)&&/\.html?$/i.test(u.pathname)}catch{return false}}
const chromeName=n=>n?.match(/^mcp__chrome(?:_devtools)?__(\w+)$/)?.[1];
// Only built-in DOM inspection, not arbitrary page JS. Control changes are explicitly limited
// to simulation controls on a run-observed local offline game, not arbitrary buttons or sites.
function simScript(fn){if(typeof fn!=='string'||fn.length>3500)return false;
 const obj='[A-Za-z_$][\\w$]*';const dom="document\\.getElementById\\('[-\\w]+'\\)";
 const value=`!?(?:b\\.textContent|${dom}(?:\\.(?:textContent|value)|\\.classList\\.contains\\('[-\\w]+'\\))|(?:window\\.)?(?:SK|app)(?:\\.${obj})+)(?:\\s*\\?\\s*'[-\\w ]{1,40}'\\s*:\\s*'[-\\w ]{1,40}')?`;
 const fields=`\\{\\s*${obj}\\s*:\\s*${value}(?:\\s*,\\s*${obj}\\s*:\\s*${value})*\\s*\\}`;
 const prefix="(?:const b=document\\.getElementById\\('btn-speed'\\); b\\.click\\(\\); b\\.click\\(\\); |document\\.getElementById\\('btn-(?:auto|speed|play)'\\)\\.click\\(\\); )?";
 return new RegExp(`^\\(\\)\\s*=>\\s*(?:\\(\\s*${fields}\\s*\\)|\\{\\s*${prefix}return ${fields};?\\s*\\})$`).test(fn.trim());}
function repairTrace(n,pages){const a=n.arguments||{},tool=chromeName(n.name);if(!pages.has(a.pageId))return false;
 if(tool==='click'){if(n.status==='error'&&/^Error: No snapshot found for page \d+\./.test(n.error||''))return true;return pages.get(a.pageId).controls.has(a.uid)}
 if(tool==='wait_for'||tool==='list_console_messages')return !a.filePath;
 return tool==='evaluate_script'&&simScript(a.function)&&!a.filePath&&!a.sourcePath&&!a.args;
}
function trackPages(text,pages,cwd,opened){if(!localPage(opened,cwd)||!text.includes('## Pages'))return;for(const line of text.replaceAll('\\n','\n').split('\n')){const m=line.match(/^\s*(\d+): .*?\(((?:file|https?):\/\/[^)]+)\)(?: \[selected\])?\s*(?:$|["}])/);if(m){const id=+m[1];if(m[2]===opened&&line.includes('[selected]')){if(pages.get(id)?.url!==m[2])pages.set(id,{url:m[2],controls:new Set()})}}}}
function trackSnapshot(page,text){if(!page)return;for(const m of text.replaceAll('\\"','"').matchAll(/uid=([\w-]+)\s+button\s+"([^"\n]{1,100})"/g)){const generation=m[1].split('_')[0];if(page.generation!==generation){page.controls.clear();page.generation=generation}if(/^(?:[▶▷►]\s*)?(?:watch \(auto-pilot\)|play \(human\)|speed|[124][×x])$/i.test(m[2]))page.controls.add(m[1]);}}
export const callFingerprint=(name,input)=>digest(name+'\0'+JSON.stringify(input||{},(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v));
export function healingDecision(s,branch,cwd,replays=new Set(),evidence=new Set()){ const j=s.pendingEffects;if(!j?.opaque||!j.operations?.length||j.lostUncertain||s.design||!Array.isArray(branch))return null;
 const work=[s.goal,s.scope,s.criteria].join(' ');if(!/\boffline\b|do not start live/i.test(work))return null;
 const errors=j.operations.filter(o=>o.result!=='returned');if(!errors.length||errors.some(o=>o.result!=='error'))return null;
 const needed=new Set(j.operations.map(o=>o.iteration)),done=new Set(),observed=new Set(),approved=new Map(),calls=new Map(),pages=new Map(),faults=new Map();let it=0;
 const game=/\boffline\b/i.test(s.goal)&&/\bgame\b/i.test(s.goal);const mark=(id,kind)=>approved.set(it+':'+digest(id).slice(0,16),kind);
 for(const entry of branch){const m=entry.message;if(!m)continue;const content=Array.isArray(m.content)?m.content:[];const text=typeof m.content==='string'?m.content:content.filter(x=>x.type==='text').map(x=>x.text).join('\n');
  if(m.role==='user'){const h=text.match(/^\[pi-loop ([\w-]+) (\d+)\]/);it=h&&h[1]===s.id?+h[2]:0;pages.clear();calls.clear();continue}
  if(!needed.has(it))continue;
  if(m.role==='assistant'){if(m.stopReason==='stop')done.add(it);else done.delete(it);for(const x of content)if(x.type==='toolCall')calls.set(x.id,x);continue}
  if(m.role!=='toolResult')continue;const x=calls.get(m.toolCallId);if(!x||x.name!==m.toolName)continue;const a=x.arguments||{},tool=chromeName(x.name);
  if(m.isError&&x.name==='bash'){const k=it+':'+digest(x.id).slice(0,16);let why='isolated offline test failed';const assertion=text.match(/^AssertionError \[ERR_ASSERTION\]: ([^\r\n]{1,160})$/m);try{if(assertion)why+=': '+clean(assertion[1])}catch{}faults.set(k,why)}
  const trace=m.nestedCalls?.complete===true?m.nestedCalls.calls:null;
  const addFile=raw=>{if(typeof raw!=='string'||/[\x00-\x1f]/.test(raw))return;const p=path.resolve(cwd,raw);if(inside(p,cwd)){const rel=path.relative(cwd,p);evidence.delete(rel);evidence.add(rel)}};
  if(!m.isError&&x.name==='read')addFile(a.path);if(!m.isError&&tool==='take_screenshot')addFile(a.filePath);for(const n of trace||[])if(n.status==='ok'&&chromeName(n.name)==='take_screenshot')addFile(n.arguments?.filePath);
  const key=it+':'+digest(x.id).slice(0,16);const recorded=j.operations.find(o=>o.iteration===it&&o.id===digest(x.id).slice(0,16));
  // Mixed external workflows never become eligible just because a later search failed.
  const browserAction=t=>['click','wait_for','list_console_messages','new_page','close_page','list_pages','evaluate_script','take_snapshot','take_screenshot'].includes(t);
  const discovery=x.name==='codemode'&&m.details?.calls?.length===0&&/^\s*return\s+await\s+api\(\s*(['"])mcp__chrome(?:_devtools)?\1\s*\);?\s*$/.test(a.code);
  if(recorded&&recorded.result==='returned'&&!discovery&&!(x.name==='bash'&&(searchOnly(a.command)||recorded.isolated)||game&&(browserAction(tool)||x.name==='codemode'&&Array.isArray(trace)&&trace.every(n=>browserAction(chromeName(n.name))))))return null;
  const outOfScope=n=>{const t=chromeName(n.name),v=n.arguments||{};return (t==='new_page'&&!localPage(v.url,cwd))||(['take_screenshot','take_snapshot','evaluate_script'].includes(t)&&[v.filePath,v.sourcePath].some(p=>p&&(!inside(path.resolve(cwd,p),cwd))))};if((recorded&&outOfScope({name:x.name,arguments:a}))||trace?.some(outOfScope))return null;
  if(Array.isArray(trace)&&trace.some(n=>j.operations.some(o=>o.id===digest(n.id).slice(0,16)&&o.iteration===it)&&!browserAction(chromeName(n.name))))return null;
  if(!m.isError)observed.add(key);if(Array.isArray(trace))for(const n of trace)if(n.status==='ok')observed.add(it+':'+digest(n.id).slice(0,16));
  if(game){for(const n of (trace||[]))if(['click','close_page'].includes(chromeName(n.name))||chromeName(n.name)==='evaluate_script'&&(!simScript(n.arguments?.function)||/\.click\(/.test(n.arguments.function)))replays.add(callFingerprint(n.name,n.arguments));if(x.name==='codemode'&&trace?.some(n=>['click','close_page'].includes(chromeName(n.name))))replays.add(callFingerprint(x.name,a));if(['click','close_page'].includes(tool))replays.add(callFingerprint(x.name,a))}
  if(x.name==='codemode'&&Array.isArray(trace)){
   const safe=n=>game&&repairTrace(n,pages);
   if(m.isError&&(!trace.length||trace.every(n=>['ok','error'].includes(n.status)&&safe(n))))mark(x.id,trace.length?'local browser check':'tool call did not dispatch');
   for(const n of trace){const tool=chromeName(n.name);if(n.status==='error'&&safe(n))mark(n.id,'local browser check');if(['navigate_page','close_page'].includes(tool)||(['evaluate_script','click'].includes(tool)&&!safe(n)))pages.delete(n.arguments?.pageId)}
   if(!m.isError){const opens=trace.filter(n=>chromeName(n.name)==='new_page'&&n.status==='ok');if(opens.length===1&&trace.at(-1)===opens[0])trackPages(text,pages,cwd,opens[0].arguments?.url);const snaps=trace.filter(n=>chromeName(n.name)==='take_snapshot'&&n.status==='ok');if(snaps.length===1&&trace.every(n=>n.arguments?.pageId===snaps[0].arguments.pageId))trackSnapshot(pages.get(snaps[0].arguments.pageId),text)}
  }else if(x.name==='bash'&&m.isError&&searchOnly(a.command))mark(x.id,'workspace inspection');
  else if(game&&m.isError&&repairTrace({name:x.name,arguments:a,status:'error',error:text},pages))mark(x.id,'local browser check');
  if(['navigate_page','close_page'].includes(tool)||(['evaluate_script','click'].includes(tool)&&!repairTrace({name:x.name,arguments:a,status:m.isError?'error':'ok',error:text},pages)))pages.delete(a.pageId);if(!m.isError&&tool==='new_page')trackPages(text,pages,cwd,a.url);if(!m.isError&&tool==='take_snapshot')trackSnapshot(pages.get(a.pageId),text);
 }
 if(j.operations.some(o=>!done.has(o.iteration)||(o.result==='returned'&&!observed.has(o.iteration+':'+o.id))))return null;
 for(const o of errors)if(!done.has(o.iteration)||(!approved.has(o.iteration+':'+o.id)&&!(o.isolatedFailure&&faults.has(o.iteration+':'+o.id))))return null;
 return [...new Set(errors.map(o=>approved.get(o.iteration+':'+o.id)||faults.get(o.iteration+':'+o.id)))];}
