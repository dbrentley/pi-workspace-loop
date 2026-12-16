import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {start,receipt,halt,resume} from './core.mjs';
import {newDesign,designGate,designPrompt,finishDesign,referencedSources} from './design.mjs';
import {webMode} from './web.mjs';
import {continueRun} from './commands.mjs';

test('review keeps independent source checks across a forced yield, never across drift or resume',t=>{
 const {s,save,read,settle,dir}=setup(t);const urls=['https://example.org/a','https://example.org/b'];
 const body=doc+'## Sources\n'+urls.map(u=>u+' — watch a wave.').join('\n');save(body);s.design.research={words:[],pages:urls.map((url,i)=>({url,digest:String(i).repeat(64),iteration:1}))};s.i=1;
 settle('DRAFT: saved',[read(body)]);s.i++;s.stalls=3;s.design.research.pages[0].iteration=s.i;settle('',[read(body)]);
 assert.equal(s.phase,'active');assert.equal(s.stalls,0);assert.match(designPrompt(s),/Still to fetch: \["https:\/\/example.org\/b"\]/);
 const ready='READY: checked both.\nQUOTE: Watch the bot.';s.i++;s.design.research.pages[1].iteration=s.i;
 const paused=structuredClone(s);halt(paused,'paused','operator pause');const restarted=continueRun(paused,'',dir);restarted.i++;finishDesign(restarted,ready,[read(body)],dir);assert.notEqual(restarted.phase,'complete');
 const drift=structuredClone(s);save(body+'\nChanged');finishDesign(drift,ready,[read(body+'\nChanged')],dir);assert.notEqual(drift.phase,'complete');save(body);
 const changed=structuredClone(s);changed.design.research.pages[0].digest='f'.repeat(64);finishDesign(changed,ready,[read(body)],dir);assert.notEqual(changed.phase,'complete');
 settle(ready,[read(body)]);assert.equal(s.phase,'complete',s.next);
});
test('a complete read binds the draft even with wrapped, reversed, or absent quotes; never grants review',t=>{
 for(const answer of ['DRAFT: finished.\n\nQUOTE: Watch the bot.', 'QUOTE:\n> Watch the bot.\n\nDRAFT: finished.', 'DRAFT: finished.', 'DRAFT: finished.\nQUOTE: "Watch the bot. One map."']){
  const {s,save,read,settle}=setup(t);save();settle(answer,[read('Watch the bot.')]);assert.equal(s.design.stage,'draft');settle(answer,[read()]);assert.equal(s.design.stage,'review',s.next);assert.equal(s.phase,'active');
  settle('READY: fine.',[]);assert.equal(s.design.stage,'review');assert.equal(s.phase,'active');
  settle('READY: the observed behavior has a falsifiable acceptance case.',[read()]);assert.equal(s.phase,'complete');
 }
});
test('a reasoned READY cannot defer required rows; correcting them requires fresh independent review',t=>{
 const {s,save,read,settle}=setup(t);const partial=doc.replace('One map.','Required rows 7–10 remain provisional.');save(partial);
 settle('DRAFT: initial\nQUOTE: Watch the bot.',[read(partial)]);
 settle('READY: Remaining rows bounded by acceptance tests.\nQUOTE: Watch the bot.',[read(partial)]);
 assert.equal(s.design.stage,'revise');assert.match(s.design.gap,/Finish outstanding/);assert.notEqual(s.phase,'complete');
 save();settle('REVISED: settled all defaults.\nQUOTE: One map.',[read()]);assert.equal(s.design.stage,'review');
 settle('READY: checked all rows.\nQUOTE: Watch the bot.',[read()]);assert.equal(s.phase,'complete');
});
test('invalid multi-edits are corrected before any intent or file operation',t=>{
 const {save,gate,read,s}=setup(t);save();const valid={oldText:'One map.',newText:'Two maps.'};
 assert.match(gate('edit',{path:s.design.file,edits:[valid,{oldText:'Nonexistent.',newText:'Ignored.'}]},[read()]),/edits\[1\]/);
 assert.ok(!gate('edit',{path:s.design.file,edits:[valid]},[read()]));
});
test('research resume: search logs and access failures neither support claims nor require review fetches',t=>{
 const {dir,s,save,read}=setup(t);const source='https://example.org/rules',failed='https://example.org/products/games';
 const body=doc+`## Sources\n- ${source} — the rules explain scoring.\n- https://www.bing.com/search?q=rules and https://www.bing.com/search?q=manual — public search listings used only to reach the URLs above. Not evidence about the product.\n- ${failed} — inspected, but the fetch returned an empty JavaScript shell. Recorded as the concrete access failure rather than as a source of facts.`;
 save(body);s.inFlight=false;s.i=5;s.design.research={words:['game'],pages:[{url:source,iteration:4}],candidates:[source,failed]};
 halt(s,'paused','Design verification stalled: Remove the search listing URL from ## Sources. Cite the actual inspected pages, not the search.');
 const a=continueRun(s,'',dir);assert.match(designPrompt(a),/READBACK ONLY/);
 finishDesign(a,'DRAFT: saved\nQUOTE: Watch the bot.',[read(body)],dir);assert.equal(a.design.stage,'review',a.next);
 assert.deepEqual(a.design.research.reviewUrls,[source]);const ready='READY: behavior testable\nQUOTE: Watch the bot.';
 finishDesign(a,ready,[read(body)],dir);assert.notEqual(a.phase,'complete');a.design.research.pages[0].iteration=a.i;
 finishDesign(a,ready,[read(body)],dir);assert.equal(a.phase,'complete');
});
test('research progress clears prior stalls only once per real transition, never on repeated citation errors',t=>{
 const {s,save,read,settle}=setup(t);const url='https://example.org/rules';s.design.research={pages:[],candidates:[url]};s.stalls=3;
 settle('',[]);assert.equal(s.phase,'active');assert.equal(s.stalls,0);settle('',[]);assert.equal(s.stalls,1);
 s.design.research.pages.push({url,iteration:1});settle('',[]);assert.equal(s.stalls,0);assert.doesNotMatch(s.next,/QUOTE/);
 s.stalls=3;const body=doc+'## Sources\n- https://www.bing.com/search?q=rules — Confirms scoring.';save(body);
 const submit=()=>settle('DRAFT: saved\nQUOTE: Watch the bot.',[read(body)]);submit();assert.equal(s.phase,'active');assert.match(s.next,/remove.*listing/i);assert.equal(s.stalls,0);
 for(let i=0;i<4;i++)submit();assert.equal(s.phase,'paused');
});
test('resume a saved research draft without repeating discovery; only actual sources need fresh proof',t=>{
 const {s,dir,save,read}=setup(t);const url='https://example.org/catalog';
 const body=doc+`## Sources\n- https://www.bing.com/search?q=game — Discovery listing only (fallback); not evidence.\n- ${url} — Catalog lists games.\n`;
 save(body);s.design.research={words:['game'],pages:[{url,iteration:1}]};s.i=8;s.inFlight=false;
 halt(s,'paused','Design verification stalled: Use the stage marker and a QUOTE line from the saved spec.');
 const a=continueRun(s,'',dir);assert.match(designPrompt(a),/READBACK ONLY/);assert.doesNotMatch(designPrompt(a),/follow the controller.s exact fallback/);
 assert.ok(designGate(a,{toolName:'edit',input:{path:a.design.file}},dir,[read(body)]));
 finishDesign(a,'DRAFT: saved\nQUOTE: Watch the bot.',[read(body)],dir);assert.equal(a.design.stage,'review');
 const ready='READY: behavior testable\nQUOTE: Watch the bot.';finishDesign(a,ready,[read(body)],dir);assert.notEqual(a.phase,'complete');assert.match(a.next,/example.org\/catalog/);
 a.design.research.pages[0].iteration=a.i;finishDesign(a,ready,[read(body)],dir);assert.equal(a.phase,'complete');
});
test('a listing cannot stand in for findings, disguise an uninspected link or support a claim',t=>{
 const {s,save,read,settle}=setup(t);const url='https://example.org/catalog';s.design.research={pages:[{url,iteration:1}]};
 for(const note of ['Discovery listing only.','Discovery listing only. https://example.org/fake','Confirms exact rules.']){
 const body=doc+`## Sources\n- https://www.bing.com/search?q=game — ${note}\n- ${url}${note.endsWith('only.')?'':' — Catalog lists games.'}\n`;save(body);settle('DRAFT: saved\nQUOTE: Watch the bot.',[read(body)]);assert.equal(s.design.stage,'draft');if(note.startsWith('Confirms'))assert.match(s.next,/remove.*listing/i);
 }
});
test('Keno: a no-gap verdict with an explicit READY still needs complete independent proof',t=>{
 const {s,save,read,settle}=setup(t);save();settle('DRAFT: ready for review\nQUOTE: Watch the bot.',[read()]);
 const verdict='GAP: none — READY: inputs and scoring can be tested via AC1–AC8.\nQUOTE: Watch the bot.';
 settle(verdict,[]);assert.equal(s.design.stage,'review');assert.notEqual(s.phase,'complete');
 settle(verdict,[read()]);assert.equal(s.phase,'complete');assert.equal(s.design.stage,'ready');assert.doesNotMatch(s.actions.at(-1),/GAP:|none —/i);
});
test('ambiguous no-gap statements stay in review, real missing behavior still requires revision',t=>{
 const {s,save,read,settle}=setup(t);save();settle('DRAFT: initial\nQUOTE: Watch the bot.',[read()]);
 for(const verdict of ['GAP: none','GAP: none — READY: not ready because scoring is missing.','READY: not ready to implement.']){
  settle(verdict+'\nQUOTE: Watch the bot.',[read()]);assert.equal(s.design.stage,'review');assert.equal(s.phase,'active');
 }
 settle('GAP: No rule explains which tower is chosen.\nQUOTE: Watch the bot.',[read()]);assert.equal(s.design.stage,'revise');
});
test('resume an old false revision with fresh read-only review, never approval or inherited edits',t=>{
 const {s,dir,save,read,settle}=setup(t);save();settle('DRAFT: initial\nQUOTE: Watch the bot.',[read()]);
 Object.assign(s.design,{stage:'revise',gap:'none — READY: behavior is testable.',gapLines:['old'],reviewLines:['old']});
 halt(s,'paused','Design verification stalled: Read the entire current DESIGN.md after the last edit.');
 const resumed=continueRun(s,'',dir);assert.equal(resumed.design.stage,'review');assert.equal(resumed.phase,'active');assert.ok(!resumed.design.gap);
 assert.ok(designGate(resumed,{toolName:'edit',input:{path:s.design.file}},dir,[read()]));
 finishDesign(resumed,'READY: Complete.\nQUOTE: Watch the bot.',[],dir);assert.notEqual(resumed.phase,'complete');
 finishDesign(resumed,'READY: Complete.\nQUOTE: Watch the bot.',[read()],dir);assert.equal(resumed.phase,'complete');
 assert.equal(s.design.stage,'revise');for(const reason of ['No scoring rules.','None of the acceptance criteria define scoring.']){
  s.design.gap=reason;assert.equal(continueRun(s,'',dir).design.stage,'revise');
 }
});
test('partial final reads trigger verification only, not more edits or false revision credit',t=>{
 const {s,save,read,settle,gate}=setup(t);save();const draft='DRAFT: initial\nQUOTE: Watch the bot.';
 s.stalls=3;settle(draft,[read(doc.split('\n').slice(0,3).join('\n'))]);assert.equal(s.phase,'active');assert.equal(s.stalls,3);assert.match(designPrompt(s),/READBACK ONLY/);assert.ok(gate('edit',{path:s.design.file},[read()]));
 settle(draft,[read()]);assert.equal(s.design.stage,'review');settle('GAP: Explain the decision.\nQUOTE: The bot chooses a tower.',[read()]);
 assert.ok(!gate('edit',{path:s.design.file},[read()]));const fixed=doc.replace('chooses a tower','explains the decision');save(fixed);
 const revised='REVISED: added explanation\nQUOTE: explains the decision';settle(revised,[]);assert.match(designPrompt(s),/READBACK ONLY/);
 assert.ok(gate('write',{path:s.design.file},[read(fixed)]));settle(revised,[read(fixed)]);assert.equal(s.design.stage,'review');
});
const doc=`# Signal Keep\n## Requirements\nWatch the bot.\n## Assumptions\nOne map.\n## Behavior\nThe bot chooses a tower.\n## Acceptance criteria\nObserve a full wave.\n## Out of scope\nMultiplayer.\n`;
function setup(t){const dir=mkdtempSync(path.join(tmpdir(),'design-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const s=start('Use internet research; do not search locally',null,null,dir,true);s.design=newDesign(dir);const save=(text=doc)=>{writeFileSync(path.join(dir,s.design.file),text);s.design.claimed=true};const read=(text=doc,name=s.design.file)=>receipt('read',{content:[{type:'text',text}]},{path:name},dir);const settle=(text,reads)=>finishDesign(s,text,reads,dir);const gate=(toolName,input={},reads=[])=>designGate(s,{toolName,input},dir,reads);return {dir,s,save,read,settle,gate}}
test('existing output, hard links, outside paths, unrelated writes and other tools are never allowed targets',t=>{const {dir,s,gate}=setup(t);writeFileSync(path.join(dir,'DESIGN.md'),'user work');assert.match(gate('write',{path:'DESIGN.md'}),/occupies/);s.design=newDesign(dir);assert.equal(s.design.file,'DESIGN-2.md');assert(!gate('write',{path:s.design.file}));for(const tool of ['bash','codemode','tool_search','mcp__browser__navigate'])assert(gate(tool));for(const p of ['index.html','../DESIGN-2.md'])assert(gate('write',{path:p}));linkSync(path.join(dir,'DESIGN.md'),path.join(dir,s.design.file));assert(gate('write',{path:s.design.file}));assert(gate('read',{path:'../secrets'}));assert(!webMode(s))});
test('no completion on draft or write acknowledgment; review cannot edit; resume preserves the gap',t=>{const {s,save,read,settle,gate}=setup(t);save();settle('READY: all good\nQUOTE: Watch the bot.',[read()]);assert.equal(s.design.stage,'draft');settle('DRAFT: first design\nQUOTE: Watch the bot.',[]);assert.equal(s.design.stage,'draft');settle('DRAFT: first design\nQUOTE: Watch the bot.',[read()]);assert.equal(s.design.stage,'review');assert(gate('edit',{path:s.design.file},[read()]));settle('GAP: What does a spectator learn about a purchase?\nQUOTE: The bot chooses a tower.',[read()]);assert.equal(s.design.stage,'revise');halt(s,'paused','manual');resume(s);assert.match(designPrompt(s),/spectator/);settle('REVISED: changed it\nQUOTE: Watch the bot.',[read()]);assert.equal(s.design.stage,'revise');const fixed=doc.replace('The bot chooses a tower.','Show the target threat and purchase reason.');save(fixed);settle('REVISED: made purchases legible\nQUOTE: purchase reason',[read(fixed)]);assert.equal(s.design.stage,'review');settle('READY: inputs and visible outcomes specified\nQUOTE: purchase reason',[read(fixed)]);assert.equal(s.phase,'complete');assert.equal(s.design.stage,'ready')});
test('sources take priority; review requires current spec and source evidence',t=>{const {s,dir,save,read,gate,settle}=setup(t);writeFileSync(path.join(dir,'BRIEF.md'),'offline only');s.design=newDesign(dir,['BRIEF.md']);const src=read('offline only','BRIEF.md');assert(gate('write',{path:s.design.file}));assert(!gate('write',{path:s.design.file},[src]));save();settle('DRAFT: written\nQUOTE: Watch the bot.',[read()]);settle('READY: reviewed\nQUOTE: Watch the bot.',[read()]);assert.equal(s.phase,'active');writeFileSync(path.join(dir,'BRIEF.md'),'changed by user');settle('READY: reviewed\nQUOTE: Watch the bot.',[read(),src]);assert.equal(s.phase,'active');settle('READY: reviewed current inputs\nQUOTE: Watch the bot.',[read(),read('changed by user','BRIEF.md')]);assert.equal(s.phase,'complete')});
test('partial, stale and unrelated reads cannot verify; combined ranged reads can',t=>{const {s,save,read,settle}=setup(t);save();const msg='DRAFT: ready for review\nQUOTE: Watch the bot.';settle(msg,[read('Watch the bot.')]);assert.equal(s.design.stage,'draft');settle(msg,[read(doc,'OTHER.md')]);assert.equal(s.design.stage,'draft');const lines=doc.split('\n');const a=read(lines.slice(0,5).join('\n')+'\n\n[more lines]'),b=read(lines.slice(5).join('\n'));b.designOffset=6;settle(msg,[a,b]);assert.equal(s.design.stage,'review');save(doc.replace('Watch the bot.','New objective.'));settle('READY: reviewed\nQUOTE: Watch the bot.',[read()]);assert.notEqual(s.phase,'complete')});
test('unrelated edits and an unchanged quote do not resolve a concrete gap',t=>{const {s,save,read,settle}=setup(t);save();settle('DRAFT: initial\nQUOTE: Watch the bot.',[read()]);settle('GAP: Explain why the bot chose this tower.\nQUOTE: The bot chooses a tower.',[read()]);const padding=doc+'\nAnother map someday.\n';save(padding);settle('REVISED: extended the document\nQUOTE: Watch the bot.',[read(padding)]);assert.equal(s.design.stage,'revise');assert.match(s.next,/changed behavior/)});
test('a legitimate blocker pauses; ordinary references and quoted filenames are recognized',t=>{const {s,settle}=setup(t);settle('BLOCKED: Please provide permission to use the private rules.',[]);assert.equal(s.phase,'paused');assert.deepEqual(referencedSources('Follow RULES.md and use `brief with spaces.txt`.'),['RULES.md','brief with spaces.txt'])});
test('a verified draft retains its next stage at an optional budget boundary',t=>{const {s,save,read,settle}=setup(t);s.max=1;s.i=1;save();settle('DRAFT: first pass\nQUOTE: Watch the bot.',[read()]);assert.equal(s.phase,'paused');assert.equal(s.design.stage,'review')});
test('three invalid answers do not make a valid read-only gap report hit the stall limit',t=>{const {s,save,read,settle}=setup(t);save();settle('DRAFT: first pass\nQUOTE: Watch the bot.',[read()]);for(let i=0;i<3;i++)settle('incorrect format',[read()]);settle('GAP: Specify the bot choice.\nQUOTE: The bot chooses a tower.',[read()]);assert.equal(s.phase,'active');assert.equal(s.design.stage,'revise');assert.equal(s.stalls,0)});
test('no invented gap required; empty required sections cannot pass',t=>{const {s,save,read,settle}=setup(t);const empty=doc.replace('One map.','');save(empty);settle('DRAFT: empty assumption\nQUOTE: Watch the bot.',[read(empty)]);assert.match(s.next,/Assumptions/);save();settle('DRAFT: first design\nQUOTE: Watch the bot.',[read()]);settle('READY: all core behaviors have acceptance scenarios\nQUOTE: Observe a full wave.',[read()]);assert.equal(s.phase,'complete')});
