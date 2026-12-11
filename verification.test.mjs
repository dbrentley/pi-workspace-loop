import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {start,finish,receipt,status} from './core.mjs';
import {duplicate,inferRequirements,addRequirements,invalidate,executions,journal,reconcileRead,unresolved} from './verification.mjs';
const report=(state,checks=[],extra={})=>({state,scope:'workspace',criteria:'verify guide and helper',plan:'inspect both',action:'Inspected available results',next:'none',checks,...extra});
const check=(r,match)=>({tool:r.name,id:r.digest,match,note:'Inspected artifact'});
const goal='Verify GUIDE and that helper.mjs succeeds';

test('paired fixture: real broken helper never satisfies the run obligation; repaired helper can finish',t=>{
 const dir=mkdtempSync(join(tmpdir(),'loop-oracle-'));t.after(()=>rmSync(dir,{recursive:true}));
 writeFileSync(join(dir,'GUIDE'),'Run helper.mjs');writeFileSync(join(dir,'helper.mjs'),'process.exit(9)');
 const read=()=>receipt('read',{content:[{type:'text',text:readFileSync(join(dir,'GUIDE'),'utf8')}]},{path:'GUIDE'},dir);
 const exec=()=>spawnSync(process.execPath,['helper.mjs'],{cwd:dir});
 const s=start(goal,null,null,dir),g=read();assert.equal(exec().status,9);
 finish(s,report('done',[check(g,'Run helper'),{...check(g,'Run helper'),note:'script ran successfully'}]),[g],{cwd:dir});assert.equal(s.phase,'active');assert.ok(s.requirements.find(v=>v.kind==='read').proof);assert.match(s.next,/run helper.mjs/);
 assert.equal(receipt('bash',{isError:true,content:[]},{command:'node helper.mjs'},dir),null);
 const echo=receipt('bash',{content:[{type:'text',text:'pretend success'}]},{command:'echo node helper.mjs'},dir);finish(s,report('done',[check(echo,'success')],{requirements:[]}),[echo],{cwd:dir});assert.equal(s.phase,'active');
 writeFileSync(join(dir,'helper.mjs'),'process.exit(0)');invalidate(s,'helper.mjs');assert.ok(s.requirements.find(v=>v.kind==='read').proof);assert.equal(exec().status,0);invalidate(s,null);
 const run=receipt('bash',{details:{exitCode:0},content:[]},{command:'node helper.mjs'},dir);finish(s,report('done',[check(run,'completed successfully'),check(g,'Run helper')]),[run,read()],{cwd:dir});assert.equal(s.phase,'complete');assert(s.requirements.every(v=>v.proof));
});
test('requirements are additive, subject-specific, stable on reload and do not grant execution',()=>{
 const s=start('Read a.md and b.md');assert.equal(s.requirements.length,2);const copy=JSON.parse(JSON.stringify(s));addRequirements(copy,[{kind:'read',path:'./a.md'},{kind:'run',path:'test.mjs'}]);assert.equal(copy.requirements.length,3);assert.deepEqual(s.requirements[0],copy.requirements[0]);assert.match(status(copy),/\[ \] run test.mjs/);assert.deepEqual(inferRequirements('Do not run helper.mjs'),[]);assert.deepEqual(inferRequirements('Read a.md or b.md'),[]);assert.throws(()=>addRequirements(copy,[{kind:'read',path:'new.md'},{kind:'invented',path:'x'}]));assert.equal(copy.requirements.length,3);assert.deepEqual(executions('node helper.mjs || true'),[]);assert.deepEqual(executions('node helper.mjs; echo ok'),[]);assert.deepEqual(executions('echo node helper.mjs'),[]);assert.deepEqual(executions('node ./a.mjs && node b.mjs'),['a.mjs','b.mjs']);
});
test('blocker triage: unsupported existing-file claim gets one inspection; uncertain, missing and denied are different',()=>{
 const r=report('blocked',[],{next:'Need user to provide guide'});let s=start(goal);finish(s,r,[]);assert.equal(s.phase,'active');assert.ok(s.triage);const p=s.triage;finish(s,r,[]);assert.equal(s.phase,'paused');assert.match(s.reason,/Unconfirmed/);
 s=start(goal);finish(s,r,[],{missing:new Set([p])});assert.match(s.reason,/Missing file observed/);
 s=start(goal);finish(s,report('blocked',[],{next:'Permission denied for private input'}),[]);assert.equal(s.phase,'paused');assert.equal(s.triage,undefined);
 s=start(goal);finish(s,report('blocked',[],{next:'Please provide configuration',blocker:{kind:'missing-file',path:'.env'}}),[]);assert.equal(s.phase,'paused');assert.match(s.reason,/Sensitive input/);
});
test('exact edits with a known preimage can reconcile; opaque or divergent edits cannot silently replay',()=>{
 const s=start('edit data');const input={path:'data.md',edits:[{oldText:'old',newText:'new'}]};const result=text=>({toolName:'read',input:{path:'data.md'},content:[{type:'text',text}]});journal(s,'edit',input,undefined,[receipt('read',result('old value'),input)]);reconcileRead(s,result('new value'));assert(!unresolved(s));assert(duplicate(s,'edit',input));assert(!duplicate(s,'edit',{path:'data.md',edits:[{oldText:'new',newText:'changed'}]}));journal(s,'edit',input);reconcileRead(s,result('user value'));assert.equal(s.pendingEffects.review,'data.md');assert(unresolved(s));
});
test('oversized recovery target offers named review instead of demanding an impossible single read',()=>{const s=start('edit');journal(s,'write',{path:'large.txt',content:'actual'});assert(reconcileRead(s,{toolName:'read',input:{path:'large.txt'},details:{truncation:{truncated:true}},content:[{type:'text',text:'partial'}]}));assert.equal(s.pendingEffects.review,'large.txt');assert.equal(s.pendingEffects.reviewCause,'truncated');assert(unresolved(s))});
test('intent checkpoint survives restart: unrelated read cannot reconcile a write; divergence requires review',()=>{
 let s=start('migration');journal(s,'write',{path:'first.md',content:'after\n'});s=JSON.parse(JSON.stringify(s));const observe=(path,text)=>reconcileRead(s,{toolName:'read',input:{path},content:[{type:'text',text}]});assert(!observe('second.md','after\n'));assert(unresolved(s));observe('first.md','user intervened\n');assert.equal(s.pendingEffects.review,'first.md');assert(unresolved(s));observe('first.md','after\r\n');assert(!unresolved(s));journal(s,'bash',{command:'migration-tool'});assert(!observe('README.md','done'));assert(unresolved(s));
});
