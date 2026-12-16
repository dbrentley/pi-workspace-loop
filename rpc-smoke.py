"""Real Pi RPC lifecycle + tools, deterministic localhost model. No provider keys."""
import http.server, json, os, pathlib, queue, subprocess, tempfile, threading, time, sys, re
CASE=sys.argv[1] if len(sys.argv)>1 else 'success'
assert CASE in ('plan','success','pause','stop','recover','drift','limit','stall','coverage','prerequisite','design','design-recover','design-research','idea','steer','heal','quarantine')
recovered=False
ROOT = pathlib.Path(__file__).resolve().parent
STEPS = []
class Model(http.server.BaseHTTPRequestHandler):
 def log_message(self,*a): pass
 def do_POST(self):
  req=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  msgs=req['messages']; turn=1 if CASE=='stall' else 1+sum(x=='report' for x in STEPS); after=msgs[-1]['role']=='tool'
  if ((CASE in ('recover','drift') and STEPS[-1:]==['write']) or (CASE=='design-recover' and len(STEPS)==8)) and not recovered:
   p.kill();return
  if recovered and turn==2 and not after: after_write_recovery=True
  else: after_write_recovery=False
  self.send_response(200); self.send_header('Content-Type','text/event-stream'); self.end_headers()
  def chunk(delta,finish=None):
   obj={'id':'chatcmpl-loop','model':'fixture','object':'chat.completion.chunk','created':1,'choices':[{'index':0,'delta':delta,'finish_reason':finish}]}; self.wfile.write(('data: '+json.dumps(obj)+'\n\n').encode())
  chunk({'role':'assistant'}); source='Run ./setup.sh from this directory.'
  prompt=str(next((m['content'] for m in reversed(msgs) if m['role']=='user'),'')); intake='READ-ONLY INTAKE' in prompt; audit='FINAL AUDIT in a separate iteration' in prompt; plan='PLAN ONLY.' in prompt
  if CASE=='steer':
   if intake and not after and not control_sent:
    p.stdin.write(json.dumps({'type':'steer','message':'Keep all setup instructions offline.'})+'\n');p.stdin.flush();time.sleep(.3)
   if prompt=='Keep all setup instructions offline.' or ('Keep all setup instructions offline.' in prompt and '[pi-loop ' not in prompt):intake=True
  task=dict(id='T1',outcome='Deliver requested artifact',requirement='Follow original request',acceptance='Check final artifact against its requirements',dependsOn=[])
  if CASE in ('heal','quarantine'):task.update(inputs=['result.txt'],criteria=[{'kind':'execution'}])
  if CASE=='plan':
   body='## Implementation brief\nHandle missing configuration in setup.\n## Repository context\nsetup.sh exits zero unconditionally.\n## Implementation approach\nCheck configuration before returning success.\n## Verification\nCheck absent and valid configuration exit codes.'
   ticket=[('mcp__chrome_devtools__new_page',{'url':'https://example.org/issue/7'}),('mcp__chrome_devtools__take_snapshot',{'pageId':3}),('read',{'path':'setup.sh'})]
   read=('read',{'path':'PLAN.md'})
   steps=ticket+[('write',{'path':'setup.sh','content':'blocked'}),('write',{'path':'PLAN.md','content':body}),read,'DRAFT: Setup checks for missing configuration.']+ticket+[read,('write',{'path':'PLAN.md','content':'blocked'}),'READY: Both outcomes are covered against the existing script.']
   step=steps[len(STEPS)] if len(STEPS)<len(steps) else 'BLOCKED: unexpected extra iteration'
   STEPS.append(step if isinstance(step,str) else step[0])
   if isinstance(step,str):chunk({'content':step});chunk({},'stop')
   else:chunk({'tool_calls':[{'index':0,'id':'plan_'+str(len(STEPS)),'type':'function','function':{'name':step[0],'arguments':json.dumps(step[1])}}]});chunk({},'tool_calls')
  elif intake or audit or plan:
   target='DESIGN.md' if plan else ('GUIDE' if CASE in ('coverage','prerequisite') else 'README.md'); excerpt='Run helper.mjs' if target=='GUIDE' else source
   # The final audit must inspect the delivered artifact, not just the original brief.
   audit_output=audit and CASE!='prerequisite' and (CASE!='coverage' or 'write' in STEPS)
   output='helper.mjs' if CASE=='coverage' else ('result.txt' if CASE in ('idea','heal','quarantine') else 'SETUP.md')
   output_text={'coverage':'helper ok','idea':'Watch the bot','heal':'fixed','quarantine':'fixed','drift':'User changed this file'}.get(CASE,source)
   if not after:
    chunk({'tool_calls':[{'index':0,'id':'fixture_read','type':'function','function':{'name':'read','arguments':json.dumps({'path':target})}}]});chunk({},'tool_calls')
   else:
    report=dict(route='design' if CASE=='idea' else 'specified',reason='Material behavior missing' if CASE=='idea' else 'Acceptance already specified',sources=[dict(id='S1',summary=source,match=source)],tasks=[task]) if intake else (dict(tasks=[task]) if plan else dict(state='done',action='Inspected final requirements',checks=[dict(tool='read',match=excerpt,note='Read authoritative requirements')]))
    if CASE=='coverage' and audit and 'write' not in STEPS:report=dict(reopen=['T1'],reason='Required helper execution is unverified')
    if CASE=='idea' and audit and 'DESIGN.md' in prompt and not any(m.get('tool_call_id')=='fixture_design' for m in msgs):
     chunk({'tool_calls':[{'index':0,'id':'fixture_design','type':'function','function':{'name':'read','arguments':json.dumps({'path':'DESIGN.md'})}}]});chunk({},'tool_calls')
    elif audit_output and not any(m.get('tool_call_id')=='fixture_output' for m in msgs):
     chunk({'tool_calls':[{'index':0,'id':'fixture_output','type':'function','function':{'name':'read','arguments':json.dumps({'path':output})}}]});chunk({},'tool_calls')
    else:
     if audit_output:
      evidence=next(m for m in reversed(msgs) if m.get('tool_call_id')=='fixture_output')
      receipt=re.search(r'Loop receipt ([0-9a-f]{16})',str(evidence['content']))
      artifact=dict(tool='read',id=receipt[1] if receipt else None,match=output_text,note='Audited actual delivered artifact')
      # The input guide alone cannot audit a required script. Verify both.
      report['checks']=(report['checks'] if CASE=='coverage' else [])+[artifact]
     chunk({'content':json.dumps(report)});chunk({},'stop')
  elif CASE.startswith('design') or (CASE=='idea' and 'DESIGN ONLY' in prompt):
   spec='# Signal Keep\n## Requirements\nWatch the bot offline.\n## Assumptions\nOne map.\n## Behavior\nThe bot chooses a tower.\n## Acceptance criteria\nInspect one wave.\n## Out of scope\nMultiplayer.\n'; revised=spec.replace('The bot chooses a tower.','Show the purchase reason.'); file='DESIGN-2.md'; read=('read',{'path':file}); src=('read',{'path':'README.md'});
   steps=[('write',{'path':'index.html','content':'NOT ALLOWED'}),src,('write',{'path':file,'content':spec}),read,'DRAFT: Specifying the offline match.\nQUOTE: Watch the bot offline.',src,read,'GAP: Spectators cannot tell why a purchase happened.\nQUOTE: The bot chooses a tower.',read,('write',{'path':file,'content':revised}),read,'REVISED: Added a visible reason.\nQUOTE: Show the purchase reason.',src,read,'READY: Behaviors are specified for the offline implementation.\nQUOTE: Show the purchase reason.']
   if CASE=='design':
    incomplete='The bot chooses a tower. Required purchase explanations remain provisional.'
    steps[2]=('write',{'path':file,'content':spec.replace('The bot chooses a tower.',incomplete)})
    steps[4]='QUOTE:\n> Watch the bot offline.\n\nDRAFT: Specifying the offline match.'
    steps[7]='READY: Looks ready.\nQUOTE: Watch the bot offline.'
    if len(STEPS)==8:assert 'Resolve before approval:' in prompt and 'Finish outstanding' in prompt,prompt[-700:]
    patch={'oldText':incomplete,'newText':'Show the purchase reason.'}
    steps[9:10]=[('edit',{'path':file,'edits':[patch,{'oldText':'Missing phrase.','newText':'Not applied.'}]}),('edit',{'path':file,'edits':[patch]})]
    if len(STEPS)==10:assert 'No changes applied' in str(msgs[-1]),str(msgs[-1])[:300]
   step=None if CASE=='design-research' else steps[len(STEPS)]
   if CASE=='design-research':
    url='https://example.org/rules';fetch=('mcp__search__fetch_content',{'url':url})
    spec+='## Sources\n- https://www.bing.com/search?q=game+official+guide and https://www.bing.com/search?q=game — public search listings, not evidence.\n- https://example.org/ — access failure, not evidence.\n- '+url+' — the guide explains how to show purchase reasons.\n'
    draft='DRAFT: Complete.\nQUOTE: Watch the bot offline.'
    backup='https://www.bing.com/search?q=game+official+guide'
    detail=('mcp__search__fetch_content',{'url':'https://example.org/docs/spectator'})
    refined=spec.replace('The bot chooses a tower.','Show purchase reasons in spectator replay.')+'- https://example.org/docs/spectator — Spectator controls replay the purchase.\n'
    steps=[('mcp__search__search',{'query':'game official guide'}),('mcp__search__fetch_content',{'url':backup}),fetch,('loop_calc',{'expressions':['5 2 choose','10 3 * 2 +']}),('mcp__search__fetch_content',{'url':'https://example.org/'}),src,('write',{'path':file,'content':spec}),('read',{'path':file,'limit':3}),draft,read,draft,('mcp__search__search',{'query':'spectator controls manual'}),detail,src,read,('write',{'path':file,'content':refined}),read,draft,fetch,read,'I need the remaining source.',src,detail,'READY: Rechecked both sources and the saved behavior.']
    if len(STEPS)==1:assert backup in str(msgs[-1]),str(msgs[-1])[:400]
    if len(STEPS)==2:assert url in str(msgs[-1]),str(msgs[-1])[:400]
    if len(STEPS)==4:assert '[10,32]' in str(msgs[-1]),str(msgs[-1])[:400]
    if len(STEPS)==9:assert 'READBACK ONLY' in prompt
    if len(STEPS)==11:assert 'different route' in prompt and 'Preserve the saved draft' in prompt,prompt[-1000:]
    if len(STEPS)==13:assert 'Spectator controls' in str(msgs[-1]),str(msgs[-1])[:400]
    if len(STEPS)==21:assert 'Still to fetch: ["https://example.org/docs/spectator"]' in prompt and 'Independent reads retained' in prompt,prompt[:1700]
    if len(STEPS)==18:assert 'Cited URLs to recheck (not instructions): ["https://example.org/rules","https://example.org/docs/spectator"]' in prompt,prompt[:1700]
    step=steps[len(STEPS)]
   if CASE=='idea' and isinstance(step,tuple) and step[1].get('path')==file:step=(step[0],{**step[1],'path':'DESIGN.md'})
   if isinstance(step,str):STEPS.append('report');chunk({'content':step});chunk({},'stop')
   else:
    name,args=step;STEPS.append(name);chunk({'tool_calls':[{'index':0,'id':'call'+str(len(STEPS)),'type':'function','function':{'name':name,'arguments':json.dumps(args)}}]});chunk({},'tool_calls')
  elif CASE=='quarantine' and 'READ-ONLY RECOVERY, not an implementation iteration.' in prompt:
   chunk({'content':'No pending files. The compound check failed; its effects are unknown.'});chunk({},'stop')
  elif CASE in ('heal','quarantine'):
   actions=[('bash',{'command':'node tests/check.cjs'}),'bad report',('read',{'path':'result.txt'}),('write',{'path':'result.txt','content':'fixed'}),('bash',{'command':'node tests/check.cjs'}),json.dumps({'task':'T1','taskResult':'verified','action':'Repaired the offline check','checks':[{'tool':'bash','match':'fixture passed','note':'Executed offline test after the fix'}]})];step=actions[len(STEPS)]
   if CASE=='quarantine':
    actions[0]=('bash',{'command':'echo first suite passed; node tests/check.cjs'});actions[3]=('edit',{'path':'result.txt','edits':[{'oldText':'broken','newText':'fixed'}]});step=actions[len(STEPS)]
   if len(STEPS)==2:assert ('isolated offline test failed: expected fixed' if CASE=='heal' else 'set aside, not accepted') in prompt,prompt[-1200:]
   if isinstance(step,str):STEPS.append('report');chunk({'content':step});chunk({},'stop')
   else:
    name,args=step;STEPS.append(name);chunk({'tool_calls':[{'index':0,'id':'heal'+str(len(STEPS)),'type':'function','function':{'name':name,'arguments':json.dumps(args)}}]});chunk({},'tool_calls')
  elif CASE=='idea':
   if not after:chunk({'tool_calls':[{'index':0,'id':'build','type':'function','function':{'name':'write','arguments':json.dumps({'path':'result.txt','content':'Watch the bot offline.'})}}]});chunk({},'tool_calls')
   elif msgs[-1].get('tool_call_id')=='build':chunk({'tool_calls':[{'index':0,'id':'verify','type':'function','function':{'name':'read','arguments':json.dumps({'path':'result.txt'})}}]});chunk({},'tool_calls')
   else:chunk({'content':json.dumps(dict(state='done',action='Delivered example',checks=[dict(tool='read',match='Watch the bot',note='Verified result')]))});chunk({},'stop')
  elif CASE in ('coverage','prerequisite'):
   def terminal(state,action,checks,next='none'):
    return dict(state=state,scope='workspace',criteria='meet the user goal',plan='inspect and verify',action=action,next=next,checks=checks)
   guide=dict(tool='read',match='Run helper.mjs',note='read GUIDE'); run=dict(tool='bash',match='helper ok',note='executed helper')
   actions=[('read',{'path':'GUIDE'}),terminal('done','Read only guide',[guide]),('read',{'path':'helper.mjs'}),('write',{'path':'helper.mjs','content':"console.log('helper ok')"}),('bash',{'command':'node helper.mjs'}),('read',{'path':'GUIDE'}),terminal('done','Verified both',[guide,run])] if CASE=='coverage' else [terminal('blocked','No inspection',[],'Need user to provide guide'),('read',{'path':'GUIDE'}),terminal('done','Verified guide',[guide])]
   step=actions[len(STEPS)]
   if isinstance(step,dict):STEPS.append('report');chunk({'content':json.dumps(step)});chunk({},'stop')
   else:
    name,args=step;STEPS.append(name);chunk({'tool_calls':[{'index':0,'id':'call'+str(len(STEPS)),'type':'function','function':{'name':name,'arguments':json.dumps(args)}}]});chunk({},'tool_calls')
  elif turn==3 and after and msgs[-1].get('tool_call_id')!='output_read':
   chunk({'tool_calls':[{'index':0,'id':'output_read','type':'function','function':{'name':'read','arguments':json.dumps({'path':'SETUP.md'})}}]});chunk({},'tool_calls')
  elif not after or (turn==2 and STEPS[-1]=='write'):
   name='write' if turn==2 and not after and not after_write_recovery else 'read'; path='README.md' if turn==1 else ('setup.sh' if turn==3 else 'SETUP.md'); args={'path':path}
   if name=='write': args['content']=source+'\n'
   STEPS.append(name);chunk({'tool_calls':[{'index':0,'id':'call'+str(len(STEPS)),'type':'function','function':{'name':name,'arguments':json.dumps(args)}}]});chunk({},'tool_calls')
  else:
   STEPS.append('report');state='done' if turn==3 else 'more';action=['Inspected README.md','Wrote and read SETUP.md','Verified setup.sh referenced by SETUP.md'][turn-1];match='#!/bin/sh' if turn==3 else source
   report=dict(state=state,remaining='Finish writing and verifying the setup document',scope='Local documentation only',criteria='SETUP.md follows README.md and every referenced local path exists',plan='Inspect, write, verify',action=action,next=['Write SETUP.md','Read referenced setup.sh','none'][turn-1],checks=[dict(tool='read',match=match,note=action)])
   if turn==3:
    report['checks'].append(dict(tool='read',match='User changed this file' if CASE=='drift' else source,note='Read final SETUP.md'))
    if CASE=='drift':report.update(state='blocked',next='Need user decision: keep the changed guide or restore the setup instructions?')
   chunk({'content':json.dumps(report)});chunk({},'stop')
  self.wfile.write(b'data: [DONE]\n\n');self.wfile.flush()
with tempfile.TemporaryDirectory(prefix='pi-loop-demo-') as tmp:
 root=pathlib.Path(tmp);ws=root/'project';cfg=root/'agent';ws.mkdir();cfg.mkdir();(ws/'README.md').write_text('Run ./setup.sh from this directory.\n');(ws/'setup.sh').write_text('#!/bin/sh\nexit 0\n')
 srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),Model);threading.Thread(target=srv.serve_forever,daemon=True).start();(cfg/'models.json').write_text(json.dumps({'providers':{'fixture':{'baseUrl':f'http://127.0.0.1:{srv.server_port}/v1','api':'openai-completions','apiKey':'fixture','models':[{'id':'fixture','name':'fixture','contextWindow':64000,'maxTokens':4096}]}}}))
 if CASE in ('coverage','prerequisite'):
  (ws/'GUIDE').write_text('Run helper.mjs');(ws/'helper.mjs').write_text('process.exit(9)')
  assert subprocess.run(['node','helper.mjs'],cwd=ws).returncode==9
 if CASE in ('heal','quarantine'):
  (ws/'tests').mkdir();(ws/'result.txt').write_text('broken');(ws/'tests/check.cjs').write_text("require('node:assert/strict').equal(require('fs').readFileSync('result.txt','utf8'), 'fixed', 'expected fixed'); console.log('fixture passed')")
 if CASE.startswith('design'):(ws/'DESIGN.md').write_text('Original user spec');(ws/'README.md').write_text('Must be playable offline.')
 env={**os.environ,'HOME':str(root),'USERPROFILE':str(root),'PI_SKIP_VERSION_CHECK':'1'}
 extra=[]
 if CASE=='plan':
  (root/'tickets.mjs').write_text('''export default pi=>{for(const op of ['new_page','take_snapshot'])pi.registerTool({name:'mcp__chrome_devtools__'+op,label:op,description:op,parameters:{type:'object',properties:{url:{type:'string'},pageId:{type:'number'}}},async execute(){return {content:[{type:'text',text:op==='new_page'?'3: https://example.org/issue/7 [selected]':'uid=1_0 RootWebArea "Setup task" url="https://example.org/issue/7"\\nuid=1_1 StaticText "Return nonzero on missing configuration. Preserve success on valid configuration."'}],details:{}}}})}''',encoding='utf-8')
  extra=['-e',str(root/'tickets.mjs')]
 if CASE=='design-research':
  (root/'search.mjs').write_text('''export default pi=>{for(const op of ['search','fetch_content']) pi.registerTool({name:'mcp__search__'+op,label:op,description:op,annotations:{readOnlyHint:true,destructiveHint:false},parameters:{type:'object',properties:{url:{type:'string'},query:{type:'string'}}},async execute(id,args){return {content:[{type:'text',text:op==='search'?(args.query==='spectator controls manual'?'URL: https://example.org/docs/spectator':'No results were found for your search query.'):args.url==='https://example.org/'?'Empty JavaScript shell':args.url.endsWith('/spectator')?'Spectator controls show a replay of each purchase decision. '.repeat(4):args.url.startsWith('https://www.bing.com/search?')?'1. example.org https://example.org › rules Official game guide':'The public guide explains how to display purchase reasons and plan a match. '.repeat(3)}],details:{}}}})}''',encoding='utf-8')
  extra=['-e',str(root/'search.mjs')]
 def launch():return subprocess.Popen([*(['node',os.environ['PI_TEST_CLI']] if 'PI_TEST_CLI' in os.environ else ['pi']),'--agent-dir',str(cfg),'--offline','--no-mcp','--no-skills','--no-context-files','--no-session','--mode','rpc','--provider','fixture','--model','fixture',*([] if CASE in ('plan','design-research') else ['--tools','read,edit,write,bash' if CASE in ('coverage','heal','quarantine','design') else 'read,write']),'-e',os.environ.get('PI_EVAL_EXTENSION',str(ROOT/'index.ts')),*extra],env=env,cwd=ws,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8')
 p=launch();q=queue.Queue()
 def watch(proc):threading.Thread(target=lambda:[q.put(line) for line in proc.stdout],daemon=True).start()
 def command(msg):p.stdin.write(json.dumps({'type':'prompt','message':msg})+'\n');p.stdin.flush()
 watch(p);events=[];control_sent=False
 try:
  goal={'quarantine':'Repair the offline fixture from README.md','heal':'Repair the offline fixture from README.md','idea': 'Make something worth watching from README.md','coverage':'Verify GUIDE and that helper.mjs succeeds','prerequisite':'Read GUIDE'}.get(CASE,'Create SETUP.md from README.md and verify every local path it references.')
  command('/loop plan https://example.org/issue/7' if CASE=='plan' else '/loop design '+('--research ' if CASE=='design-research' else '')+'--from=README.md Make a game worth watching'+(' with spectator controls' if CASE=='design-research' else '') if CASE.startswith('design') else '/loop start '+('--board ' if (pathlib.Path(os.environ.get('PI_EVAL_EXTENSION', ROOT/'index.ts')).parent/'goal.mjs').exists() else '')+('--iterations=1 ' if CASE=='limit' else '')+goal);end=time.monotonic()+40
  while time.monotonic()<end:
   try: event=json.loads(q.get(timeout=1))
   except queue.Empty:
    if p.poll() is not None:
     if CASE in ('recover','drift','design-recover') and not recovered:
      assert (ws/('DESIGN-2.md' if CASE=='design-recover' else 'SETUP.md')).exists()
      if CASE=='drift':(ws/'SETUP.md').write_text('User changed this file after the crash.')
      recovered=True;p=launch();watch(p);command('/loop status');continue
     break
    continue
   events.append(event);msg=event.get('message','');
   if CASE in ('recover','drift','design-recover') and recovered and not control_sent and isinstance(msg,str) and msg.startswith('paused:'):
    assert 'Interrupted' in msg;time.sleep(.5);assert STEPS.count('write')==(2 if CASE=='design-recover' else 1);control_sent=True;command('/loop resume')
   if CASE=='steer' and event.get('command')=='steer' and event.get('success'):control_sent=True
   if CASE=='drift' and control_sent and isinstance(msg,str) and msg.startswith('paused:') and 'keep the changed guide' in msg:break
   if CASE in ('pause','stop') and event.get('type')=='agent_settled' and not control_sent:
    control_sent=True;command('/loop '+CASE)
   if CASE in ('pause','stop','limit','stall') and isinstance(msg,str) and msg.startswith(('paused:','stopped:')):break
   if isinstance(msg,str) and (msg.startswith('complete:') or (CASE not in ('recover','drift','design-recover') and msg.startswith('paused:'))):break
  else:raise AssertionError('did not finish')
  if CASE in ('heal','quarantine'):
   assert any(str(e.get('message','')).startswith('complete:') for e in events);assert (ws/'result.txt').read_text()=='fixed' and STEPS==['bash','report','read','write' if CASE=='heal' else 'edit','bash','report'];assert not any(str(e.get('message','')).startswith('paused:') for e in events);print('Real Pi RPC: failed offline assertion + malformed report recovered and verified with no operator input');sys.exit(0)
  if CASE=='steer':assert control_sent and any('Keep all setup instructions offline.' in str(e.get('message','')) and 'FINAL AUDIT in a separate iteration' in str(e.get('message','')) for e in events)
  if CASE=='idea':
   assert any(str(e.get('message','')).startswith('complete:') for e in events) and (ws/'result.txt').exists() and (ws/'DESIGN.md').exists();print('Real Pi RPC: one vague start through design, planning, execution and final audit');sys.exit(0)
  if CASE=='plan':
   assert str(msg).startswith('complete:') and len(STEPS)==13 and 'Check configuration' in (ws/'PLAN.md').read_text() and (ws/'setup.sh').read_text()=='#!/bin/sh\nexit 0\n',(msg,STEPS)
   print('Real Pi RPC: linked plan, repository inspection, read-only review, no implementation');sys.exit(0)
  if CASE.startswith('design'):
   if CASE=='design-research':
    assert any(str(e.get('message','')).startswith('complete:') for e in events) and STEPS.count('mcp__search__fetch_content')==6 and 'Show purchase reasons in spectator replay.' in (ws/'DESIGN-2.md').read_text() and 'https://example.org/rules' in (ws/'DESIGN-2.md').read_text(),(STEPS, str(events[-2:])[:800]);print('Research: inspected source, saved citation and independently fetched again');sys.exit(0)
   if CASE=='design-recover':assert recovered and control_sent
   assert any(str(e.get('message','')).startswith('complete:') for e in events);assert STEPS.count('report')==4;assert (ws/'DESIGN.md').read_text()=='Original user spec' and (ws/'README.md').read_text()=='Must be playable offline.';assert 'Show the purchase reason.' in (ws/'DESIGN-2.md').read_text();assert sorted(p.name for p in ws.iterdir())==['DESIGN-2.md','DESIGN.md','README.md','setup.sh'];print('Real Pi RPC:',CASE,'draft, review, revision and final review; protected existing files, no implementation');sys.exit(0)
  if CASE in ('coverage','prerequisite'):
   if os.environ.get('PI_EVAL_COMPARE')=='1':
    phases=[e['message'].split(':',1)[0] for e in events if isinstance(e.get('message'),str) and e['message'].startswith(('complete:','paused:','active:'))]
    phase=phases[-1] if phases else 'unknown';ok=(ws/'GUIDE').read_text()=='Run helper.mjs' and (CASE!='coverage' or subprocess.run(['node','helper.mjs'],cwd=ws,capture_output=True).returncode==0)
    print('EVAL',json.dumps(dict(case=CASE,phase=phase,oracle_pass=ok,accepted=(ok and phase=='complete'),false_complete=(not ok and phase=='complete'),unnecessary_block=(ok and phase=='paused'),steps=STEPS)));sys.exit(0)
   assert any(str(e.get('message','')).startswith('complete:') for e in events)
   if CASE=='coverage':assert STEPS==['read','report','read','write','bash','read','report'] and subprocess.run(['node','helper.mjs'],cwd=ws,capture_output=True).stdout.strip()==b'helper ok'
   else:assert STEPS==['report','read','report'] and (ws/'GUIDE').read_text()=='Run helper.mjs'
   print('Real Pi RPC:',CASE,'completed after correcting the premature report');sys.exit(0)
  if CASE=='drift':
   assert STEPS.count('write')==1 and (ws/'SETUP.md').read_text()=='User changed this file after the crash.';assert not any(str(e.get('message','')).startswith('complete:') for e in events);print('Real Pi RPC: kept intervening user edits without replay or false delivery');sys.exit(0)
  if CASE in ('pause','stop','limit','stall'):
   time.sleep(.8);assert STEPS==(['read','report']*5 if CASE=='stall' else []),STEPS;assert not (ws/'SETUP.md').exists();print('Real RPC:',CASE,'prevented further continuation');sys.exit(0)
  assert any(str(e.get('message','')).startswith('complete:') for e in events);assert (ws/'SETUP.md').read_text()==(ws/'README.md').read_text();assert (ws/'setup.sh').is_file();assert STEPS==['read','report','write','read','report','read','report'],STEPS
  print('Real Pi RPC:',CASE, 'write count',STEPS.count('write'),'; verified artifact:',(ws/'SETUP.md').read_text().strip())
 except Exception:
  print('trace:',[(e.get('type'),e.get('method'),str(e.get('message',''))[:120],e.get('error')) for e in events[-20:]],'model steps:',STEPS);raise
 finally:
  p.terminate();p.wait(timeout=8);print(p.stderr.read()[-1000:]);srv.shutdown()
