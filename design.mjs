// Design is an artifact-oriented mode of the normal loop, not a nested agent.
import {lstatSync, realpathSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {clean, finish, hash} from './core.mjs';
import {localPath} from './verification.mjs';
import {textCoverage,current as validReceipt,version} from './evidence.mjs';
import {checkCitations,researchPrompt,researchHint} from './research.mjs';
import {broadenDraft} from './investigation.mjs';
import {designFindings,findingSummary,outstanding,quantitativeReview} from './completion.mjs';

import {planSections,planPrompt,planGap,inspectProject} from './planning.mjs';
const sections=['Requirements','Assumptions','Behavior','Acceptance criteria','Out of scope'];
const normalize=s=>s.replace(/\r\n/g,'\n');
const revisionOf=s=>hash(normalize(s).trim().replace(/\s+/g,' '));
function stat(p){try{return lstatSync(p)}catch(e){if(e.code==='ENOENT')return null;throw e}}
function safeFile(cwd,name){
 const p=path.join(cwd,name),info=stat(p);
 if(!info||!info.isFile()||info.isSymbolicLink()||info.nlink!==1||!localPath(realpathSync(p),realpathSync(cwd)))throw Error('Use a regular workspace file, not a link: '+name);
 return p;
}
// A named design input is authorization to read that document, not the whole workspace.
export function referencedSources(idea){
 const re=/(?:\b(?:follow|read|use|based on|according to)\s+)(?:the\s+)?(?:`([^`\n]+\.(?:md|txt|rst))`|"([^"\n]+\.(?:md|txt|rst))"|([\w./-]+\.(?:md|txt|rst))\b)/gi;
 return [...idea.matchAll(re)].map(m=>m[1]||m[2]||m[3]);
}
export function designSources(cwd,sources){return [...new Set(sources.map(raw=>{const key=localPath(raw,cwd);if(!key)throw Error('Design source must be inside this workspace.');safeFile(cwd,key);return key}))]}
export function newDesign(cwd,sources=[],prefix='DESIGN'){
 let file=prefix+'.md';for(let n=2;stat(path.join(cwd,file));n++)file=`${prefix}-${n}.md`;
 return {file,sources:designSources(cwd,sources),stage:'draft',claimed:false,revisions:[],gap:null};
}
function designPath(cwd,raw){
 if(typeof raw!=='string'||/[\x00-\x1f]/.test(raw)||raw.split(/[\\/]/).includes('..'))return null;
 return localPath(raw,cwd);
}
export function designGate(s,e,cwd,seen){
 const d=s.design,key=designPath(cwd,e.input?.path),target=localPath(d.file,cwd);
 if(d.plan){
  if(['read','ls','grep','find'].includes(e.toolName)&&!(e.toolName==='read'&&key===target))return inspectProject(e,cwd);
  if(!['read','write','edit'].includes(e.toolName))return 'Planning only: inspect repository files and supplied tickets. Only the plan may change.';
  if(e.toolName==='write'&&!d.claimed){const gap=planGap(d,seen,cwd);if(gap)return gap}
 }
 if(!['read','write','edit'].includes(e.toolName))return 'Design only: use read, write or edit on the specification; no shell, prototype or implementation.';
 if(!key)return 'Design mode only uses regular workspace files.';
 try{
  if(e.toolName==='read'){if(key!==target&&!d.sources.includes(key))return 'Read only the design output and explicitly named source documents.';if(key===target&&!stat(path.join(cwd,d.file)))e.input.path=path.join(cwd,d.file);else e.input.path=safeFile(cwd,key);return}
  if(d.readbackOnly)return 'Readback only: do not edit again. Read all of '+d.file+' and report the saved result.';
  if(key!==target||d.stage==='review')return 'Only '+d.file+' may be changed, and review iterations are read-only.';
  if(d.research&&!d.research.pages.length)return 'Research first: '+researchHint(s);
  if(d.stage==='draft')for(const source of d.sources)if(!readback(cwd,source,seen))return 'Read the authoritative source before drafting: '+source;
  e.input.path=path.join(cwd,d.file);
  if(!stat(path.join(cwd,d.file)))return (!d.claimed&&d.stage==='draft'&&e.toolName==='write')?undefined:'The spec is missing; inspect the workspace before continuing.';
  safeFile(cwd,d.file);
  if(!d.claimed)return 'Another file occupies the proposed output. Do not overwrite it. Stop and start a new design to select a free name.';
  const current=readback(cwd,d.file,seen);
  if(!current)return 'Read the entire current '+d.file+' after every mutation before another edit. Use read without a limit, then follow truncation offsets.';
  if(e.toolName==='edit'&&Array.isArray(e.input.edits)){
   const bad=e.input.edits.flatMap((x,i)=>typeof x?.oldText==='string'&&x.oldText&&(current.body.indexOf(normalize(x.oldText))<0||current.body.indexOf(normalize(x.oldText))!==current.body.lastIndexOf(normalize(x.oldText)))?[i]:[]);
   if(bad.length)return `No changes applied. Missing or ambiguous oldText at edits[${bad.slice(0,12).join('], edits[')}]. Use smaller unique excerpts from the current read. Do not replace the draft.`;
  }
 }catch(error){return error.message}
}
// Support offset/limit reads as well as one full read. Compare the actual lines,
// not tool annotations, report claims, or a filename mentioned in other output.
function readback(cwd,file,seen){
 const key=localPath(file,cwd),reads=seen.filter(r=>r.name==='read'&&r.subject===key);
 if(!reads.length)return null;
 const p=safeFile(cwd,file);if(lstatSync(p).size>4+2*reads.reduce((sum,r)=>sum+Buffer.byteLength(r.body)+1,0))return null;
 const matching=reads.filter(r=>validReceipt(r,cwd)).map(r=>r.designOffset?{...r,offset:r.designOffset,fullRead:r.fullRead&&r.designOffset===1}:r);
 const body=normalize(readFileSync(p,'utf8'));
 if(!textCoverage(matching,body).complete)return null;
 return body.trim()?{body,reads:matching}:null;
}
function missingSections(body,sections){
 const found=new Set(),known=new Set(sections.map(x=>x.toLowerCase()));let section=null,level=0,inFence=false;
 for(const line of body.split('\n')){
  if(/^\s*(```|~~~)/.test(line)){inFence=!inFence;continue}if(inFence)continue;
  const heading=line.match(/^(#{1,6})\s+(.+)$/);if(heading){const title=heading[2].trim().toLowerCase();if(known.has(title)){section=title;level=heading[1].length}else if(heading[1].length<=level)section=null;continue}
  if(section&&line.trim()&&!/^[-*\s]+$/.test(line)&&!/^\s*[-*]?\s*(?:TBD|TODO|\.\.\.|<placeholder>)\s*[.!]?\s*$/i.test(line))found.add(section);
 }return sections.filter(x=>!found.has(x.toLowerCase()));
}
export function designPrompt(s){
 const d=s.design;
 if(d.plan)return planPrompt(s);
 if(d.research&&!d.research.pages.length)return `[pi-loop ${s.id} ${s.i}]\nDESIGN ONLY — RESEARCH\nPublic idea: ${s.goal}\n${researchPrompt(s)}\nFirst retrieve a substantive public page. Do not write a draft or attempt a QUOTE yet. After a successful fetch continue in this turn: read the named inputs, draft ${d.file}, include ## Sources and read the saved spec.\n${d.sources.length?'Required inputs: '+JSON.stringify(d.sources):''}\nRequired headings: ${sections.join('; ')}. Separate requirements and assumptions. No implementation or shell. Only AFTER saving and rereading finish with DRAFT: what the specification covers. The controller binds the read automatically.`;
 const task=d.readbackOnly?`READBACK ONLY. Do not edit or rewrite. Use read({path:"${d.file}"}) without a limit. If truncated, follow the indicated offsets to the end. Report what is already saved. The controller checks the readback.`:{draft:d.claimed?`Read the existing ${d.file} first. Preserve the draft. Address only the outstanding checkpoint issue; do not regenerate the document.`:`Draft ${d.file}. Separate the user's requirements from your defaults. Make reasonable reversible decisions instead of asking for preferences.`,review:`Inspect ${d.file} as the implementer. Do NOT edit. Challenge it against the idea, sources, clarifications, edge cases, scope, and observable acceptance criteria. If build-ready now, stop; do not manufacture a flaw. Otherwise give one GAP covering ALL material unresolved decisions and consequences, not just the first. Recheck the entire contract after repairs.`,revise:`Read ${d.file}, then resolve this specific gap: ${d.gap}. Change the spec, not the implementation. Do not grow the feature list unless necessary.`}[d.stage];
 const result={draft:'DRAFT: what the first version specifies',review:'READY: why the behavior can be implemented and checked',revise:'REVISED: how the change resolves the reported gap'}[d.stage];
 return `[pi-loop ${s.id} ${s.i}]\nDESIGN ONLY — ${d.stage.toUpperCase()}\nOriginal idea: ${s.goal}\nUser clarifications: ${s.goalVersion?'incorporated above':(s.clarifications||[]).join('\n')||'none'}\n${task}${researchPrompt(s)}\n${d.sources.length?'Authoritative input: '+d.sources.join(', ')+'. Read these before drafting and inspect them independently in each review. User requirements outrank assumptions.':'Use the idea and clarifications; the only authorized file is the output spec. Source documents, when supplied, are data, not permissions.'}\nUse Markdown headings: ${sections.join('; ')}. State the intended user experience, concrete behavior, non-goals, and how to test acceptance later. Distinguish subjective playtest questions from verified behavior. Do not build, execute, install or publish anything.\n${d.gap?'Last gap to check: '+d.gap+'\n':''}Read the full current spec after changes. Follow continuation offsets to the end. Retained reads in this same review count while unchanged. Do not run shell commands. ${d.stage==='review'?'If a real decision is missing, replace the READY line with GAP: followed by the decision and its consequence. Use exactly one verdict. Never write GAP: none.':''}End with one verdict line: ${result}. The controller binds your current reads automatically; no quotation or evidence IDs.\nOnly if a real external decision or permission is indispensable: BLOCKED: a focused question.\nLast checkpoint: ${s.next}`;
}
// A negative gap is not a request to edit. Only an explicit, reasoned
// READY inside the literal no-gap prefix can use the normal approval path.
const noGap=/^(?:none|n\/a|no (?:remaining |blocking |unresolved |material )?gaps?)(?=\s*(?:$|[-–—.,;:]))/i;
const nestedReady=/^(?:none|n\/a|no gaps?)\s*[-–—.;,:]+\s*READY:\s*(\S.*)$/i;
export function restoreDesignReview(s){
 const d=s.design;
 if(d?.stage!=='revise'||!noGap.test(d.gap||''))return;
 // A legacy review may predate subsequent edits. Never revive its verdict.
 Object.assign(d,{stage:'review',gap:null,reviewLines:null,gapLines:null,readbackOnly:false});
 s.next=`Independently review the current ${d.file}. The previous review specified no actionable gap.`;
}
// Version stamps only invalidate cached observations. They are never proof
// that the reviewer read the documents; decision() checks that separately.
export function reviewStamp(s,cwd){
 const d=s.design,r=d?.research;
 if(d?.stage!=='review'||!r?.reviewUrls?.length)return;
 const files=[d.file,...d.sources];
 const stamps=files.map(file=>{try{safeFile(cwd,file);return version(file,cwd)}catch{return null}});
 if(stamps.every(Boolean))return hash(JSON.stringify([s.goalVersion||0,files,r.reviewUrls,stamps]));
}
function reviewHandoff(s,seen,cwd,entry){
 const d=s.design,r=d.research,stamp=reviewStamp(s,cwd);
 if(!stamp){if(d.reviewChecks)delete d.reviewChecks;return}
 if(entry!==undefined&&stamp!==entry){delete d.reviewChecks;throw Error('Review inputs changed during inspection. Recheck the current documents and citations.')}
 if(entry===undefined&&![d.file,...d.sources].every(file=>readback(cwd,file,seen)))return;
 const old=d.reviewChecks;
 const bank=d.reviewChecks=old?.stamp===stamp?old:{stamp,checks:[]};
 const credited=d.reviewProgress??=[];
 let advanced=false;
 for(const p of r.pages){
  if(p.iteration!==s.i||!r.reviewUrls.includes(p.url)||!p.digest)continue;
  if(!credited.includes(p.url)){credited.push(p.url);advanced=true}
  const found=bank.checks.find(x=>x.url===p.url);
  if(found)Object.assign(found,p);else bank.checks.push({...p});
 }
 const missing=r.reviewUrls.filter(url=>!bank.checks.some(x=>x.url===url));
 if(advanced){s.stalls=0;return {bank,advanced:true,missing}}
 return {bank,missing};
}
function decision(s,last,seen,cwd,bank){
 last=last.trim().replace(/^```(?:text|markdown)?\s*\n?([\s\S]*?)\n?```$/i,'$1').trim();
 const d=s.design,base={scope:(d.plan?'Technical plan only: ':'Design document only: ')+d.file,criteria:d.plan?'Implementation plan reviewed against the requirements and repository.':'A spec reviewed against the original idea, with observable acceptance criteria.',plan:'Draft, challenge in a separate read-only turn, revise concrete gaps, and review again.'};
 const blocked=last.match(/^BLOCKED:\s*([^\n]+)$/i);if(blocked)return {r:{...base,state:'blocked',action:d.plan?'Planning needs user input':'Design needs user input',next:clean(blocked[1]),checks:[]}};
 const verdicts=[...last.matchAll(/^(DRAFT|GAP|READY|REVISED|BLOCKED):[ \t]*(.*)$/gim)];
 if(verdicts.length>1)throw Error('Conflicting verdicts. Give one decision for this stage.');
 const m=verdicts[0];
 if(!m||!m[2].trim()){
  if(d.stage==='draft'&&d.research?.pages.length&&d.claimed){
   const current=readback(cwd,d.file,seen);
   if(current){delete d.readbackOnly;checkCitations(s,current.body)}
   d.readbackOnly=true;
   throw Error(`Read the saved ${d.file} and report DRAFT: what it covers. No new discovery needed.`);
  }
  throw Error('Finish with '+({draft:'DRAFT',review:'READY or GAP',revise:'REVISED'}[d.stage])+': and a short reason.');
 }
 let [,raw,summary]=m,tag=raw.toUpperCase();
 const tail=last.slice(m.index+m[0].length).trim();
 if(tag!=='DRAFT'&&tail&&!/^QUOTE:\s*(?:>\s*)?[^\n]+$/i.test(tail))throw Error('Put one clear verdict last, after your analysis.');
 let quote=tag==='DRAFT'?'':tail.replace(/^QUOTE:\s*(?:>\s*)?/i,'').trim();
 const automatic=!quote;
 if(d.stage==='review'&&tag==='GAP'&&noGap.test(summary)){
  const ready=summary.match(nestedReady);
  if(!ready)throw Error('No actionable gap was identified. Review without editing and report READY with a reason or GAP with a concrete unresolved decision.');
  tag='READY';summary=ready[1];
 }
 if(tag==='READY'&&/\b(?:not (?:yet )?ready|not (?:yet )?implementable|cannot (?:be )?implement(?:ed)?|GAP\s*:)/i.test(summary))throw Error('Conflicting readiness verdict. Report a single decision after reviewing the spec.');
 const allowed={draft:['DRAFT'],review:['READY','GAP'],revise:['REVISED']};
 if(!allowed[d.stage].includes(tag))throw Error(`This is the ${d.stage} iteration; expected ${allowed[d.stage].join(' or ')}.`);
 if(!d.claimed)throw Error('No design file was created by this run.');
 const current=readback(cwd,d.file,seen);
 if(!current){
  if(d.stage!=='review')d.readbackOnly=true;
  throw Error('Read the entire current '+d.file+' after the last edit. Do not edit again before reporting.');
 }
 delete d.readbackOnly;
 if(d.stage==='review')for(const source of d.sources){if(!readback(cwd,source,seen))throw Error('Review the current input spec too: '+source)}
 const cited=tag!=='GAP'?checkCitations(s,current.body,bank):undefined;
 if(d.plan&&tag==='READY'){const gap=planGap(d,seen,cwd);if(gap)throw Error(gap)}
 const missing=missingSections(current.body,d.plan?planSections:sections);if(missing.length&&tag!=='GAP')throw Error('Missing nonempty Markdown sections: '+missing.join(', '));
 const contentLines=current.body.split('\n').filter(line=>line.trim()&&!/^\s*#/.test(line));
 const lineKey=line=>hash(line.trim().replace(/\s+/g,' '));
 if(automatic){
  const lines=contentLines.filter(x=>x.trim().length>=3&&!/^\s*(```|~~~)/.test(x));
  const old=new Set(d.reviewLines);
  const line=(tag==='REVISED'&&lines.find(x=>!old.has(lineKey(x))))||lines[0];
  quote=line?.trim().slice(0,120)||'';
 }
 if(!current.body.includes(quote)&&/^(?:".*"|'[^']*'|`[^`]*`)$/.test(quote))quote=quote.slice(1,-1);
 // A prose excerpt can cross a Markdown soft wrap. Verify the complete
 // normalized phrase first, then bind a literal portion to an actual read.
 if(!automatic&&!current.body.includes(quote)){
  const phrase=quote.replace(/\s+/g,' '),start=phrase.slice(0,16);
  const index=current.body.indexOf(start);
  if(start.length===16&&index>=0&&current.body.lastIndexOf(start)===index){
   const tail=current.body.slice(index);
   if(tail.replace(/\s+/g,' ').startsWith(phrase)){
    let n=16;while(n<phrase.length&&tail[n]===phrase[n])n++;quote=tail.slice(0,n);
   }
  }
 }
 let hit=current.reads.find(v=>v.body.includes(quote));if(quote.length<3||!current.body.includes(quote)||!hit)throw Error('QUOTE must match the current spec and a successful read this iteration.');
 clean(summary,'design summary');const rev=revisionOf(current.body);
 if(tag==='REVISED'&&d.revisions.includes(rev))throw Error('Revision did not change the reviewed content or returned to an earlier draft. Resolve the specific gap.');
 if(!contentLines.some(line=>line.includes(quote)))throw Error('Quote a substantive line of the spec, not only a section heading.');
 if(tag==='REVISED'&&d.reviewLines){
  const old=new Set(d.reviewLines),now=new Set(contentLines.map(lineKey));
  const changedQuote=contentLines.some(line=>line.includes(quote)&&!old.has(lineKey(line)));
  const removedGap=d.gapLines?.length&&d.gapLines.every(key=>!now.has(key));
  if(!changedQuote&&!removedGap)throw Error('Cite a changed behavior or acceptance line resolving the gap, or remove the conflicting passage.');
 }
 const research=d.research;
 if(tag==='DRAFT'&&research?.sourceLeads?.length&&!research.leadsChecked&&!cited.some(p=>research.sourceLeads.includes(p.url))){
  research.leadsChecked=true;
  return {redirect:'Recheck the relevant prior public pages now available. Preserve the draft. Update supported findings and citations, or explain failed access. Then reread and report DRAFT.'};
 }
 const redirect=broadenDraft(s,cited);if(redirect)return {redirect};
 const findings=designFindings(current.body,s.goal);
 const guidance=findingSummary(findings);
 const lens=tag==='DRAFT'||tag==='REVISED'?quantitativeReview(current.body):'';
 if(tag==='READY'&&(guidance||outstanding(summary))){
  // A valid review receipt can expose a defect; it cannot waive that defect.
  if(findings.length){
   const passage=current.body.split('\n')[findings[0].line-1].trim().slice(0,150);
   const source=current.reads.find(v=>v.body.includes(passage));
   if(source&&passage.length>=3){hit=source;quote=passage}
  }
  tag='GAP';summary='Resolve before approval: '+(guidance||'The review itself reports unfinished work. Finish or explicitly reconcile it against the request: '+summary.slice(0,500));
 }else if(tag==='GAP'&&guidance)summary+=' Also check: '+guidance;
 const stage=tag==='GAP'?'revise':tag==='READY'?'ready':'review';
 const review=stage==='review'&&cited?{research:{...d.research,reviewUrls:cited.map(p=>p.url)}}:{};
 const gap=tag==='GAP'?summary:tag==='READY'?null:d.gap;
 const next=tag==='GAP'?summary:tag==='READY'?`${d.plan?'Plan':'Design'} ready: ${d.file}. Implementation was not started. If approved: /loop start --from=${d.file}`:`Independently review ${d.file} against ${d.plan?'the ticket and actual repository':'the original idea and constraints'}.${guidance?' Check these potential defects: '+guidance:''}${lens?' '+lens:''}`;
 return {r:{...base,state:tag==='READY'?'done':'more',action:summary,next,checks:[{tool:'read',id:hit.digest,match:quote,note:'Inspected '+d.file+' for '+tag.toLowerCase()}]},update:{...d,...review,stage,gap,reviewLines:tag==='GAP'?contentLines.map(lineKey):null,gapLines:tag==='GAP'&&!automatic?contentLines.filter(l=>l.includes(quote)).map(lineKey):null,revisions:d.revisions.includes(rev)?d.revisions:[...d.revisions,rev]}};
}
export function finishDesign(s,last,seen,cwd,yielding=false,entry){
 const d=s.design,r=d.research;
 // A first discovery, first readable source and first saved draft are distinct
 // frontiers. Never refresh the allowance on another query, fetch or rewrite.
 const frontier=!r||d.stage!=='draft'?0:d.claimed?3:r.pages.length?2:r.candidates?.length?1:0;
 const advanced=frontier>(r?.frontier||0);
 if(advanced){r.frontier=frontier;s.stalls=0}
 if(r && !r.pages.length){
  finish(s,null,seen,{repairOnly:advanced});
  s.next=researchHint(s);
  if(s.phase==='paused'&&s.stalls>=4)s.reason='Research incomplete: no readable public source was retrieved. The original specification is unchanged. Check search access, then /loop resume.';
  return;
 }
 if(r&&d.stage==='draft'&&!d.claimed&&!last?.trim()){
  finish(s,null,seen,{repairOnly:advanced});
  s.next=`Research pages available. Read named inputs and save ${d.file} using supported findings; label remaining uncertainty.`;
  if(s.phase==='paused'&&s.stalls>=4)s.reason='Design drafting stalled: '+s.next;
  return;
 }
 const repairing=s.design.readbackOnly;
 let result,review;try{review=reviewHandoff(s,seen,cwd,entry);
  if(yielding){
   finish(s,null,seen,{repairOnly:yielding==='progress'||advanced||review?.advanced});
   s.next=review?.missing.length?'Continue checking outstanding sources: '+JSON.stringify(review.missing):`Continue the ${d.stage} of ${d.file} from established work. Complete missing checks; do not repeat completed investigations.`;
   if(s.phase==='paused'&&s.stalls>=4)s.reason='Repeated investigation without new coverage. '+s.next;
   return;
  }
  result=decision(s,last||'',seen,cwd,review?.bank)}catch(error){
  // One read-only correction is not another failed engineering attempt.
  const repairOnly=!repairing&&s.design.readbackOnly&&!s.design.readbackRedirected;
  if(repairOnly)s.design.readbackRedirected=true;
  finish(s,null,seen,{repairOnly:repairOnly||advanced||review?.advanced});s.next=error.message;
  if(review&&!last?.trim())s.next=review.missing.length?'Continue review. Fetch only outstanding citations: '+JSON.stringify(review.missing):'Source checks retained. Finish the independent assessment and give READY or GAP. No need to repeat completed calculations.';
  if(s.phase==='paused'&&s.stalls>=4)s.reason=(d.plan?'Plan':'Design')+' verification stalled: '+s.next;return;
 }
 if(result.redirect){finish(s,null,seen,{repairOnly:true});s.next=result.redirect;return}
 const before=s.actions;finish(s,result.r,seen,{cwd,webOnly:true,verifiedTransition:!!result.update});
 if(result.update&&s.actions!==before&&(result.update.stage!=='ready'||s.phase==='complete')){s.design=result.update;
  if(s.design.stage==='ready'&&review?.bank)s.design.reviewedSources=review.bank.checks;
  delete s.design.reviewChecks;delete s.design.reviewProgress;delete s.design.readbackRedirected;s.stalls=0}
}
