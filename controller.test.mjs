import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {registerLoop} from './controller.mjs';

// Drive the real controller with controllable Pi events and a fault-injectable store.
function fixture(t){
 const hooks={},messages=[],notices=[];let handler,state=null,aborts=0,fail=false;
 const db={get:()=>structuredClone(state),put:s=>{if(fail)throw Error('disk unavailable');state=structuredClone(s)},close(){}};
 const ctx={cwd:'.',isIdle:()=>true,hasPendingMessages:()=>false,abort:()=>aborts++,ui:{notify:m=>notices.push(m)}};
 const emit=(name,event={})=>hooks[name]?.(event,ctx);
 registerLoop({on:(n,h)=>hooks[n]=h,registerCommand:(_,c)=>handler=c.handler,sendUserMessage:m=>messages.push(m),getAllTools:()=>[]},()=>db);
 emit('session_start');t.after(()=>{fail=false;emit('session_shutdown')});
 return {emit,cmd:x=>handler(x,ctx),get state(){return state},get aborts(){return aborts},messages,notices,breakStore:()=>{fail=true},repairStore:()=>{fail=false},
 async enter(){const n=messages.length;for(let i=0;i<100&&messages.length===n;i++)await wait(10);assert.equal(messages.length,n+1);emit('before_agent_start',{prompt:messages.at(-1)})},
 batch(names,outputs){emit('turn_start');for(const toolName of names)emit('tool_call',{toolName,input:{}});for(const [i,text] of outputs.entries())emit('tool_result',{toolName:names[i],input:{},content:[{type:'text',text}]})},
 report(state='done'){const report={state,scope:'local',criteria:'inspect file',plan:'verify',action:'checked file',next:'continue',checks:[{tool:'read',match:'original text',note:'checked artifact'}]};emit('message_end',{message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:JSON.stringify(report)}]}});emit('agent_settled')}
 };
}
test('input takeover aborts and gates subsequent tool calls until settled',async t=>{const f=fixture(t);await f.cmd('start build');await f.enter();f.emit('input',{source:'interactive',text:'new goal'});assert.equal(f.aborts,1);assert.equal(f.state.phase,'paused');assert(f.emit('tool_call',{toolName:'write',input:{}}).block);f.emit('agent_settled',{aborted:true});assert.equal(f.emit('tool_call',{toolName:'write',input:{}}),undefined)});
test('deadline still aborts if checkpoint storage fails',async t=>{const f=fixture(t);await f.cmd('start --minutes=0.015 build');await f.enter();f.breakStore();await wait(1000);assert.equal(f.aborts,1);assert(f.notices.some(m=>m.includes('NOT saved')));assert(f.emit('tool_call',{toolName:'edit',input:{}}).block);assert.equal(f.messages.length,1);f.emit('agent_settled',{aborted:true});f.repairStore();await f.cmd('status');assert.equal(f.state.phase,'paused')});
test('failed timer reservation dispatches no work',async t=>{const f=fixture(t);await f.cmd('start build');f.breakStore();await wait(450);assert.equal(f.messages.length,0);assert(f.notices.some(m=>m.includes('NOT saved')))});
test('resume clarification survives a report replacing next',async t=>{const f=fixture(t);await f.cmd('start build');await f.cmd('pause');await f.cmd('resume Preserve saved games.');await f.enter();f.batch(['read'],['original text']);f.report('more');await f.enter();assert.deepEqual(f.state.clarifications,['Preserve saved games.']);assert.match(f.messages.at(-1),/Preserve saved games\./)});
for(const parallel of [false,true])test('stale evidence cannot finish after shell mutation; parallel='+parallel,async t=>{const f=fixture(t);await f.cmd('start build');await f.enter();f.batch(['read'],['original text']);if(parallel)f.batch(['read','bash'],['original text','changed']);else f.batch(['bash'],['changed']);f.report();assert.equal(f.state.phase,'active');assert.equal(f.state.stalls,1);await f.enter();f.batch(['read'],['original text after fresh inspection']);f.report();assert.equal(f.state.phase,'complete')});
