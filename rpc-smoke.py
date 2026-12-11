"""Real Pi RPC lifecycle + tools, deterministic localhost model. No provider keys."""
import http.server, json, os, pathlib, queue, subprocess, tempfile, threading, time, sys, signal
CASE=sys.argv[1] if len(sys.argv)>1 else 'success'
assert CASE in ('success','pause','stop','recover','limit','stall')
recovered=False
ROOT = pathlib.Path(__file__).resolve().parent
STEPS = []
class Model(http.server.BaseHTTPRequestHandler):
 def log_message(self,*a): pass
 def do_POST(self):
  req=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  msgs=req['messages']; turn=1 if CASE=='stall' else 1+sum(x=='report' for x in STEPS); after=msgs[-1]['role']=='tool'
  if CASE=='recover' and not recovered and STEPS[-1:]==['write']:
   p.kill();return
  if recovered and turn==2 and not after: after_write_recovery=True
  else: after_write_recovery=False
  self.send_response(200); self.send_header('Content-Type','text/event-stream'); self.end_headers()
  def chunk(delta,finish=None):
   obj={'id':'chatcmpl-loop','model':'fixture','object':'chat.completion.chunk','created':1,'choices':[{'index':0,'delta':delta,'finish_reason':finish}]}; self.wfile.write(('data: '+json.dumps(obj)+'\n\n').encode())
  chunk({'role':'assistant'}); source='Run ./setup.sh from this directory.'
  if not after or (turn==2 and STEPS[-1]=='write'):
   name='write' if turn==2 and not after and not after_write_recovery else 'read'; path='README.md' if turn==1 else ('setup.sh' if turn==3 else 'SETUP.md'); args={'path':path}
   if name=='write': args['content']=source+'\n'
   STEPS.append(name);chunk({'tool_calls':[{'index':0,'id':'call'+str(len(STEPS)),'type':'function','function':{'name':name,'arguments':json.dumps(args)}}]});chunk({},'tool_calls')
  else:
   STEPS.append('report');state='done' if turn==3 else 'more';action=['Inspected README.md','Wrote and read SETUP.md','Verified setup.sh referenced by SETUP.md'][turn-1];match='#!/bin/sh' if turn==3 else source
   report=dict(state=state,scope='Local documentation only',criteria='SETUP.md follows README.md and every referenced local path exists',plan='Inspect, write, verify',action=action,next=['Write SETUP.md','Read referenced setup.sh','none'][turn-1],checks=[dict(tool='read',match=match,note=action)])
   chunk({'content':json.dumps(report)});chunk({},'stop')
  self.wfile.write(b'data: [DONE]\n\n');self.wfile.flush()
with tempfile.TemporaryDirectory(prefix='pi-loop-demo-') as tmp:
 root=pathlib.Path(tmp);ws=root/'project';cfg=root/'agent';ws.mkdir();cfg.mkdir();(ws/'README.md').write_text('Run ./setup.sh from this directory.\n');(ws/'setup.sh').write_text('#!/bin/sh\nexit 0\n')
 srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),Model);threading.Thread(target=srv.serve_forever,daemon=True).start();(cfg/'models.json').write_text(json.dumps({'providers':{'fixture':{'baseUrl':f'http://127.0.0.1:{srv.server_port}/v1','api':'openai-completions','apiKey':'fixture','models':[{'id':'fixture','name':'fixture','contextWindow':64000,'maxTokens':4096}]}}}))
 env={**os.environ,'HOME':str(root),'USERPROFILE':str(root),'PI_SKIP_VERSION_CHECK':'1'}
 def launch():return subprocess.Popen([*(['node',os.environ['PI_TEST_CLI']] if 'PI_TEST_CLI' in os.environ else ['pi']),'--agent-dir',str(cfg),'--offline','--no-mcp','--no-skills','--no-context-files','--no-session','--mode','rpc','--provider','fixture','--model','fixture','--tools','read,write','-e',str(ROOT/'index.ts')],env=env,cwd=ws,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8')
 p=launch();q=queue.Queue()
 def watch(proc):threading.Thread(target=lambda:[q.put(line) for line in proc.stdout],daemon=True).start()
 def command(msg):p.stdin.write(json.dumps({'type':'prompt','message':msg})+'\n');p.stdin.flush()
 watch(p);events=[];control_sent=False
 try:
  command('/loop start '+('--iterations=1 ' if CASE=='limit' else '')+'Create SETUP.md from README.md and verify every local path it references.');end=time.monotonic()+40
  while time.monotonic()<end:
   try: event=json.loads(q.get(timeout=1))
   except queue.Empty:
    if p.poll() is not None:
     if CASE=='recover' and not recovered:
      assert (ws/'SETUP.md').exists();recovered=True;p=launch();watch(p);command('/loop status');continue
     break
    continue
   events.append(event);msg=event.get('message','');
   if CASE=='recover' and recovered and not control_sent and isinstance(msg,str) and msg.startswith('paused:'):
    assert 'Interrupted' in msg;time.sleep(.5);assert STEPS.count('write')==1;control_sent=True;command('/loop resume')
   if CASE in ('pause','stop') and event.get('type')=='agent_settled' and not control_sent:
    control_sent=True;command('/loop '+CASE)
   if CASE in ('pause','stop','limit','stall') and isinstance(msg,str) and msg.startswith(('paused:','stopped:')):break
   if isinstance(msg,str) and msg.startswith('complete:'):break
  else:raise AssertionError('did not finish')
  if CASE in ('pause','stop','limit','stall'):
   time.sleep(.8);assert STEPS==['read','report']*(5 if CASE=='stall' else 1),STEPS;assert not (ws/'SETUP.md').exists();print('Real RPC:',CASE,'prevented further continuation');sys.exit(0)
  assert any(str(e.get('message','')).startswith('complete:') for e in events);assert (ws/'SETUP.md').read_text()==(ws/'README.md').read_text();assert (ws/'setup.sh').is_file();assert STEPS==['read','report','write','read','report','read','report'],STEPS
  print('Real Pi RPC:',CASE, 'write count',STEPS.count('write'),'; verified artifact:',(ws/'SETUP.md').read_text().strip())
 except Exception:
  print('trace:',[(e.get('type'),e.get('method'),str(e.get('message',''))[:120],e.get('error')) for e in events[-20:]],'model steps:',STEPS);raise
 finally:
  p.terminate();p.wait(timeout=8);print(p.stderr.read()[-1000:]);srv.shutdown()
