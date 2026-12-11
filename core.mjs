import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, realpathSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
export const hash=x=>createHash('sha256').update(x).digest('hex');
// Private, per-real-workspace, transactional checkpoint. Compare revisions so two Pi
// windows cannot both claim an iteration. Never store tool outputs or a transcript.
export function store(cwd,base=join(homedir(),'.local/state/pi-loop')){
 const dir=join(base,hash(realpathSync(cwd))); mkdirSync(dir,{recursive:true,mode:0o700});
 const file=join(dir,'checkpoint.sqlite'),db=new DatabaseSync(file); chmodSync(file,0o600);
 db.exec('PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS run(id INTEGER PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL)');
 const get=()=>{let r=db.prepare('SELECT * FROM run WHERE id=1').get();return r?{...JSON.parse(r.data),rev:r.rev}:null};
 return {file,get,close:()=>db.close(),put(s){const rev=s.rev||0;const q=rev?db.prepare('UPDATE run SET rev=rev+1,data=? WHERE id=1 AND rev=?').run(JSON.stringify(s),rev):db.prepare('INSERT OR IGNORE INTO run VALUES(1,1,?)').run(JSON.stringify(s));if(q.changes!==1)throw Error('Checkpoint changed in another window; inspect /loop status.');s.rev=rev+1;return s}};
}
const suspect=/(?:-----BEGIN .*PRIVATE KEY|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{8,}|\bBearer\s+\S+|(?:password|api[_-]?key|token|secret)\s*[:=]\s*\S+|:\/\/[^\s/]+:[^\s/]+@|[A-Za-z0-9_/-]{48,})/i;
export function clean(x,max=360){if(typeof x!=='string'||!x.trim()||x.length>max||suspect.test(x)||/[\x00-\x08\x0b-\x1f\x7f]/.test(x))throw Error('Use a short non-sensitive description.');return x.trim()}
// User-written goals are specifications, not compact model-generated status fields.
export function userText(x,label='goal'){const text=typeof x==='string'?x.trim():'';if(!text)throw Error(`Missing ${label}. Type /loop start followed by what you want Pi to do.`);if(/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{8,}|\bBearer\s+[A-Za-z0-9._~+/-]{12,}|:\/\/[^\s/]+:[^\s/]+@/i.test(text))throw Error(`The ${label} appears to contain a credential. Remove the credential itself and retry; long prompts are supported.`);return text}
export function start(goal,n=null,minutes=null){if((n!==null&&(!Number.isInteger(n)||n<1||n>40))||(minutes!==null&&(!Number.isFinite(minutes)||minutes<=0||minutes>120)))throw Error('Limits: 1–40 iterations, >0–120 minutes.');return {budgetVersion:2,id:randomUUID(),goal:userText(goal),phase:'active',scope:'Requested goal only',criteria:'Derive from request',plan:'Inspect current state and plan',actions:[],evidence:[],next:'Inspect current state; take one authorized step',i:0,max:n,left:minutes===null?null:Math.round(minutes*60000),since:Date.now(),stalls:0,reason:'',pid:process.pid}}
export const remaining=s=>s.left===null?Infinity:Math.max(0,s.left-(s.phase==='active'?Math.max(0,Date.now()-s.since):0));
export function halt(s,phase,reason){if(s.left!==null)s.left=remaining(s);Object.assign(s,{phase,reason,pid:0});return s}
export function reserve(s){if(s.phase!=='active')return false;if(!remaining(s)||(s.max!==null&&s.i>=s.max)){halt(s,'paused','Budget exhausted');return false} s.i++;return true}
export function resume(s){if(s.phase==='paused'&&!s.budgetVersion){s.max=null;s.left=null;s.budgetVersion=2}if(s.phase!=='paused'||(s.left!==null&&!s.left)||(s.max!==null&&s.i>=s.max))throw Error('Only paused runs with budget can resume.');Object.assign(s,{phase:'active',since:Date.now(),pid:process.pid,reason:'',stalls:0,next:'Inspect the effects of the last step BEFORE retrying. '+s.next.slice(-250)});return s}
export function receipt(name,result,input={}){if(!/^(read|grep|ls|find|bash|mcp__.*(?:search|fetch|read|list|get).*)$/.test(name)||result.isError||result.details?.exitCode>0)return null;const body=(result.content||[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');if(!body)return null;return {name,body,digest:hash(name+'\n'+(input.path||'')+'\n'+body).slice(0,16)}}
export function finish(s,r,receipts){if(s.phase!=='active')return;let progress=false;try{
 if(!['more','done','blocked'].includes(r.state))throw Error();const fields={};for(const k of ['scope','criteria','plan','action','next'])fields[k]=clean(r[k]);
 const evidence=(r.checks||[]).map(c=>{const source=receipts.find(v=>v.name===c.tool&&typeof c.match==='string'&&c.match.trim().length>=3&&v.body.includes(c.match));if(!source)throw Error();return {tool:source.name,id:source.digest,note:clean(c.note)}}).slice(0,6);
 if(r.state!=='blocked'&&!evidence.length)throw Error();progress=evidence.some(v=>!s.evidence.some(e=>e.id===v.id));
 Object.assign(s,{scope:s.scope==='Requested goal only'?fields.scope:s.scope,criteria:s.criteria==='Derive from request'?fields.criteria:s.criteria,plan:fields.plan,next:fields.next,actions:[...s.actions,fields.action].slice(-8),evidence:[...s.evidence,...evidence.filter(v=>!s.evidence.some(e=>e.id===v.id))].slice(-24)});
 if(!remaining(s))return halt(s,'paused','Elapsed-time limit');if(r.state==='blocked')return halt(s,'paused',fields.next);if(r.state==='done')return halt(s,'complete','Criteria checked: '+fields.action);
 }catch{s.next='Inspect existing effects before retry; last checkpoint lacked valid verification.'}s.stalls=progress?0:s.stalls+1;if(s.stalls>=4)halt(s,'paused','Verification blocked: four consecutive attempts produced no new checkable evidence, including recovery attempts. Inspect the verification tool or report format before resuming.');else if(s.stalls>=2)s.next='Recovery: diagnose the failed check, try a different verification method or advance a different unmet criterion. Previous next step: '+s.next.slice(-200);else if(!remaining(s)||(s.max!==null&&s.i>=s.max))halt(s,'paused','Budget exhausted; see pending step.');}
// Tripwires, not a sandbox: keep Pi's existing tool permissions and approval hooks.
export function consequential(name,input={}){return (name==='bash'&&/(?:\bgit\s+push\b|\bnpm\s+publish\b|\bterraform\s+(?:apply|destroy)\b|\bkubectl\s+(?:apply|delete)\b|\brm\s+-[^\s]*r[^\s]*f|\bcurl\b[^\n]*(?:--data|--upload-file|-X\s*(?:POST|PUT|DELETE)))/i.test(input.command||''))||(/^mcp__/.test(name)&&/(?:__|_)(?:send|publish|deploy|purchase|delete)(?:_|$)/.test(name))}
export function status(s){return s?`${s.phase}: ${s.goal}${s.clarifications?.length?'\nUser clarifications:\n'+s.clarifications.join('\n'):''}\n${s.i}/${s.max??'unlimited'} iterations; ${s.left===null?'no time limit':Math.ceil(remaining(s)/1000)+'s remaining'}\nScope: ${s.scope}\nCriteria: ${s.criteria}\nPlan: ${s.plan}\nLast action: ${s.actions.at(-1)||'none'}\nVerified: ${s.evidence.slice(-4).map(e=>e.note+' ['+e.tool+':'+e.id+']').join('; ')||'nothing yet'}\nNext: ${s.next}${s.reason?'\nReason: '+s.reason:''}`:'No workspace loop.'}
