// These checks deliberately recognize a small grammar. They compare observed tool
// subjects, never an agent's description of what a command allegedly did.
import path from 'node:path';
import {createHash} from 'node:crypto';

export function localPath(raw,cwd=process.cwd()) {
 if(typeof raw!=='string'||!raw.trim()||/[\x00-\x1f]/.test(raw))return null;
 const rel=path.relative(path.resolve(cwd),path.resolve(cwd,raw.replace(/^@/,'')));
 if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))return null;
 const key=rel.split(path.sep).join('/');return process.platform==='win32'?key.toLowerCase():key;
}
const atom='(?:[\\w./-]+\\.[a-zA-Z0-9]+|[A-Z][A-Z0-9_]{1,})';
const subject=`[\x60]?(${atom})[\x60]?`;
export function inferRequirements(text){
 const req=[];
 // An anchor verb followed immediately by a concrete file, or a concrete script
 // explicitly required to succeed. Don't infer an execution merely from its suffix.
 const add=(kind,p)=>{if(p&&(p.includes('.')||/^[A-Z][A-Z0-9_]+$/.test(p)))req.push({kind,path:p})};
 for(const sentence of text.split(/[;\n]|(?<=[.!?])\s+/)){
  if(/\b(?:not|never|avoid|unless|if|without|don't|either|or|optionally)\b/i.test(sentence))continue;
  let previous=null;
  for(const raw of sentence.split(/\s+(?:and|then)\s+|,\s*/i)){
   const part=raw.trim().replace(/[.!?]$/,'');
   const pass=part.match(new RegExp(`^(?:(?:verify|check)\\s+)?(?:that\\s+)?(?:running\\s+)?${subject}\\s+(?:succeeds|exits (?:with (?:code )?)?0)$`,'i'));
   if(pass){add('run',pass[1]);previous=null;continue}
   const cmd=part.match(new RegExp(`^(?:please\\s+)?(read|inspect|verify|run|execute)\\s+(?:the\\s+)?${subject}(?=\\s|$)`,'i'));
   if(cmd){previous=/^(?:run|execute)$/i.test(cmd[1])?'run':'read';add(previous,cmd[2]);continue}
   const bare=part.match(new RegExp(`^${subject}$`));if(bare&&previous)add(previous,bare[1]);else previous=null;
  }
 }
 return req;
}
export function addRequirements(s,items,cwd){
 const merged=[...(s.requirements||[])];
 for(const item of items){if(!['read','run'].includes(item?.kind))throw Error('requirement kind must be read or run');const p=localPath(item.path,cwd);if(!p)throw Error('requirement must name a workspace file');
 const id=createHash('sha256').update(item.kind+'\0'+p).digest('hex').slice(0,12);
 if(!merged.some(v=>v.id===id))merged.push({id,kind:item.kind,path:p,proof:null});}
 s.requirements=merged;
}
export function executions(command,cwd){
 if(typeof command!=='string'||/[\r\n]/.test(command))return [];
 const keys=[];for(const part of command.split(/\s*&&\s*/)){
 const m=part.trim().match(/^(?:(?:node|python3?|bash|sh)\s+([a-zA-Z0-9_./-]+)|\.\/([a-zA-Z0-9_./-]+))$/);
 if(!m||m[1]?.startsWith('-'))return [];const p=localPath(m[1]||m[2],cwd);if(!p)return [];keys.push(p)}return keys;
}
export function invalidate(s,changed){for(const v of s.requirements||[])if(!changed||v.kind==='run'||v.path===changed)v.proof=null}
export function observe(s,receipts){let advanced=false;for(const v of s.requirements||[]){const hit=receipts.find(r=>v.kind==='read'?r.name==='read'&&r.subject===v.path:r.runs?.includes(v.path));if(hit){advanced ||= !v.proof;v.proof=hit.digest}}return advanced}
export function describe(s){return (s.requirements||[]).map(v=>`${v.proof?'[x]':'[ ]'} ${v.kind} ${v.path}`).join('; ')}

// The journal is committed BEFORE a tool can run. It records intent, not file contents.
const fingerprint=text=>createHash('sha256').update(text.replace(/\r\n/g,'\n')).digest('hex');
function editedImage(before,edits){
 if(typeof before!=='string'||!Array.isArray(edits)||!edits.length)return null;
 const ranges=[];for(const edit of edits){if(typeof edit?.oldText!=='string'||!edit.oldText||typeof edit.newText!=='string')return null;const at=before.indexOf(edit.oldText);if(at<0||at!==before.lastIndexOf(edit.oldText))return null;ranges.push([at,at+edit.oldText.length,edit.newText])}
 let boundary=before.length;for(const [a,b,replacement] of ranges.sort((x,y)=>y[0]-x[0])){if(b>boundary)return null;before=before.slice(0,a)+replacement+before.slice(b);boundary=a}return before;
}
const signature=(name,input)=>createHash('sha256').update(JSON.stringify([name,input.content??null,(input.edits||[]).map(e=>[e.oldText,e.newText])])).digest('hex');
export function duplicate(s,name,input,cwd){if(!['write','edit'].includes(name))return false;const p=localPath(input?.path,cwd);return !!p&&s.reconciled?.['path:'+p]===signature(name,input)}
export function remember(s,j,key){if(j.signatures?.['path:'+key]){s.reconciled??={};s.reconciled['path:'+key]=j.signatures['path:'+key]}}
const callKey=id=>typeof id==='string'?fingerprint(id).slice(0,16):null;
export function opaqueResult(s,e,confined=false){const key=callKey(e.toolCallId),ops=s.pendingEffects?.operations;if(!key||!ops)return false;const op=ops.find(x=>x.id===key&&x.result==='pending');if(!op)return false;op.result=e.isError?'error':'returned';if(confined){op.isolated=true;if(e.isError)op.isolatedFailure=true}return true}
export function opaqueLabel(s){const ops=s.pendingEffects?.operations||[];const uncertain=ops.filter(o=>o.result!=='returned');return ops.length?(uncertain.length?'Unconfirmed calls: ':'Recent calls (a return is not proof of effects): ')+(uncertain.length?uncertain:ops).slice(-8).map(o=>`${o.tool} (iteration ${o.iteration}, ${o.result}, ${o.id})`).join('; '):'Older checkpoint: no per-call record. Inspect the preceding iteration in the Pi session.'}
export function journal(s,name,input,cwd,previous=[],callId){const j=s.pendingEffects??={paths:[],opaque:false};const p=['write','edit'].includes(name)?localPath(input?.path,cwd):null;if(p){if(!j.paths.includes(p))j.paths.push(p);j.expected??={};const key='path:'+p;j.signatures??={};j.signatures[key]=signature(name,input);const before=previous.findLast(r=>r.subject===p&&r.fullRead)?.body;const expected=name==='write'?input.content:editedImage(before,input.edits);if(typeof expected==='string')j.expected[key]=fingerprint(expected);else delete j.expected[key]}else{j.opaque=true;const id=callKey(callId);if(!id)j.lostUncertain=true;if(id){j.operations??=[];j.operations.push({id,tool:name,iteration:s.i,result:'pending'});if(j.operations.length>64){const ix=j.operations.findIndex(o=>o.result==='returned');j.lostUncertain=true;j.operations.splice(ix<0?0:ix,1)}}}invalidate(s,p)}
export function reconcileRead(s,e,cwd,{keepCurrent=false}={}){const j=s.pendingEffects;if(!j||e.toolName!=='read'||(e.input?.offset??1)!==1||e.input?.limit!=null)return false;
 const key=localPath(e.input?.path,cwd);if(!key||!j.paths.includes(key))return false;
 if(e.isError&&!missingRead(e))return false;
 // Keep is a no-op on disk, never a claim that the interrupted edit succeeded.
 // Limit this policy to individually journaled file mutations and observed text.
 const expectedImage=j.expected?.['path:'+key],body=(e.content||[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');
 if(keepCurrent&&j.signatures?.['path:'+key]&&!e.isError&&e.content?.some(x=>x.type==='text')&&!e.content.some(x=>x.type==='image')&&(!expectedImage||e.details?.truncation?.truncated||fingerprint(body)!==expectedImage)){
  s.keptFiles??=[];if(!s.keptFiles.includes(key))s.keptFiles.push(key);remember(s,j,key);j.paths=j.paths.filter(p=>p!==key);if(j.review===key){delete j.review;delete j.reviewCause}return true;
 }
 if(e.details?.truncation?.truncated){j.review=key;j.reviewCause='truncated';return true}delete j.reviewCause;const expected=j.expected?.['path:'+key];if(!expected){j.review=key;return true}if(expected){const body=e.content?.filter(x=>x.type==='text').map(x=>x.text).join('\n')??'';if(e.isError||fingerprint(body)!==expected){j.review=key;return true}}
 remember(s,j,key);j.paths=j.paths.filter(p=>p!==key);if(j.review===key)delete j.review;return true}
export function missingRead(e){return e.toolName==='read'&&e.isError===true&&e.content?.some(x=>x.type==='text'&&/\bENOENT\b|no such file or directory/i.test(x.text))}
export const unresolved=s=>!!(s.pendingEffects?.opaque||s.pendingEffects?.paths?.length);
export function blocker(s,r,fields,env){
 const msg=fields.next;
 // Never force additional probing when authorization, privacy or user input is at issue.
 if(['permission','sensitive-input'].includes(r.blocker?.kind)||/\b(permission|denied|private|credential|password|secret|approval|forbidden|not authorized)\b/i.test(msg))return {pause:true,reason:'Permission/input needed: '+msg};
 const missing=r.blocker?.kind==='missing-file'||/\b(missing|not found|does not exist|provide|supply|cannot find|locate)\b/i.test(msg);
 const named=(s.requirements||[]).filter(v=>v.kind==='read'&&msg.toLowerCase().split(/[^\w./-]+/).includes(path.basename(v.path).toLowerCase()));
 const file=r.blocker?.path||msg.match(new RegExp('(?:^|\\s|[`"\'])'+subject+'(?=[`"\',:;.!?\\s]|$)'))?.[1]||(named.length===1?named[0].path:null);
 const p=localPath(file,env.cwd);
 if(p&&/(?:^|\/)(?:\.env(?:\.|$)|\.ssh(?:\/|$)|auth\.json$|credentials?(?:\.|\/|$)|.*\.(?:pem|p12|key)$)/i.test(p))return {pause:true,reason:'Sensitive input needs user review: '+msg};
 if(env.webOnly||!missing||!p)return {pause:true,reason:'User input needed (agent report): '+msg};
 if(env.missing?.has(p))return {pause:true,reason:'Missing file observed: '+p+'. '+msg};
 if(s.triage)return {pause:true,reason:'Unconfirmed missing-file claim after one inspection turn: '+p+'. '+msg};
 s.triage=p;return {pause:false,reason:'Inspect '+p+' with read before requesting it. If present, continue the task; if absent, report the observed error. Do not seek external access.'};
}
