"""Real Pi RPC with a loopback model and independent disk/SQLite assertions.
No user workspace, provider account, or live run is used. Set PI_TEST_CLI on Windows.
"""
import http.server
import json
import os
from pathlib import Path
import queue
import re
import sqlite3
import subprocess
import tempfile
import threading
import time

EXTENSION = Path(__file__).resolve().parents[1] / 'index.ts'
NATIVE = ('native', 'mixed', 'workspace', 'lookup', 'worker', 'local_ui', 'malformed', 'visual', 'journey', 'identity_gap')
WORK = 'Start the billing worker. Check whether it is already running so there is no duplicate.'
# Disposable Pi tools. No MCP server, account, real worker or external action.
WORKER_FIXTURE = '''
import {appendFileSync} from 'node:fs';
export default function(pi) {
  let calls = 0;
  for (const op of ['get_worker', 'start_worker', 'mainframe_get_dashboard']) {
    pi.registerTool({name:'mcp__fixture__'+op, label:op, description:'Test only: '+op,
      parameters:{type:'object',properties:{id:{type:'string'},character:{type:'string'}},required:['id']},
      annotations:{readOnlyHint:op!=='start_worker'},
      async execute(_, input) {
        appendFileSync('observed.log', op+' '+input.id+'\\n');
        const state = input.character ? {online:true,characters:[{character:input.character,runtime:null,profile:{name:input.character,level:++calls+66,xp:calls===1?100:5}}]} : ++calls===1 ? {online:true,codeRunning:true} : {worker:'billing',running:true,uptime:calls};
        return {content:[{type:'text',text:JSON.stringify(state)}], details:{}};
      }});
  }
}
'''
# A scripted transport, not a browser or any claim about rendered behavior.
UI_FIXTURE = '''
import {appendFileSync,writeFileSync} from 'node:fs';
export default function(pi) {
  let clicked=false,confirmed=false,tab='';
  for (const op of ['new_page','list_pages','close_page','click','take_snapshot','list_console_messages','take_screenshot','evaluate_script']) {
    pi.registerTool({name:'mcp__chrome__'+op,label:op,description:'Test only: '+op,
      parameters:{type:'object',properties:{url:{type:'string'},isolatedContext:{type:'string'},pageId:{type:'number'},uid:{type:'string'},filePath:{type:'string'},function:{type:'string'}}},
      annotations:{readOnlyHint:op==='take_snapshot'||op==='list_console_messages'},
      async execute(_,a) {
        appendFileSync('observed.log',op+'\\n');
        if(op==='new_page'&&a.isolatedContext)clicked=confirmed=false;
        if(op==='new_page'&&a.isolatedContext)tab='5: Example ('+a.url+') [selected] isolatedContext='+a.isolatedContext;
        if(op==='close_page'&&a.pageId===5)tab='';
        if(op==='list_pages'||op==='close_page'||(op==='new_page'&&tab))return {content:[{type:'text',text:'## Pages\\n1: https://user.example/\\n'+tab}],details:{}};
        if(op==='click' && a.pageId===5 && a.uid==='1_1') clicked=true;
        if(op==='click' && clicked && a.uid==='2_1') confirmed=true;
        if(op==='take_screenshot') writeFileSync(a.filePath,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DA8J8BAAf/Af8Bf4mnAAAAAElFTkSuQmCC', 'base64'));
        const text=op==='evaluate_script'?JSON.stringify({canvasPixels:[['preview',118,72,true]]}): op==='new_page' ? '## Pages\\n5: Example ('+a.url+') [selected]' :
          op==='list_console_messages' ? '## Console messages\\n<no console messages found>' : confirmed?'Success confirmed':clicked?'Success uid=2_1 button "Confirm"\\nuid=2_2 "Checked status"':'uid=1_1 button "Play"';
        return {content:[{type:'text',text}], details:{}};
      }});
  }
}
'''
RULE = 'The saved calendar.txt must contain July.'
NOTE = 'The note is readable.'
CANCEL = 'Cancel the original calendar task. Do not create calendar.txt. Inspect the existing notes instead.'
TAIL = 'SUPERSEDED_' + 'x' * 8192
TASK = dict(id='T1', outcome='Create calendar.txt', requirement=RULE,
            acceptance='Open calendar.txt and find July.', dependsOn=[])


def state(root):
    path, = (root / '.local/state/pi-loop').glob('*/checkpoint.sqlite')
    db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
    try:
        s = json.loads(db.execute('SELECT data FROM run WHERE id=1').fetchone()[0])
        history = [(kind, json.loads(data)) for kind, data in db.execute('SELECT kind,data FROM loop_event ORDER BY seq')]
        return s, history
    finally:
        db.close()


class Model(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        msgs = request['messages']
        server = self.server
        s, history = state(server.root)
        i, stage = s['i'], s['workflow']['stage']
        count = server.counts.get(i, 0)
        server.counts[i] = count + 1
        case = server.case
        checks = [dict(tool='read', match=NOTE, note='Read notes.txt')]
        step = dict(blocked='Unexpected request')
        if case == 'transport' and i == 1:
            self.send_response(503)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(b'{"error":{"message":"Service unavailable"}}')
            return
        if case in DIRECT:
            source=('read',{'path':'RULES.md'})
            read=('read',{'path':'calendar.txt'})
            write=('write',{'path':'calendar.txt','content':'July'})
            ready='Calendar saved and checked.\nREADY'
            review=[source,read,'Confirmed July against the source.\nVERIFIED']
            work=[source,write,read,ready]
            assert 'Loop receipt ' not in str(msgs) and 'loop_checkpoint' not in {t['function']['name'] for t in request.get('tools', [])}
            if getattr(server,'followup',False):
                if count==0:
                    server.memory[stage]=('Workspace history, unchanged files' in str(msgs), 'calendar.txt' in str(msgs), 'Calendar saved and checked.' in str(msgs),bool(s['workflow']['tasks'][0]['proof']))
                steps=[read,'Read July.\n'+('READY' if stage=='execute' else 'VERIFIED')]
            elif case=='direct_tabs':
                opening=('loop_tabs',{'url':(server.root/'workspace/index.html').as_uri()})
                snapshot=('codemode',{'code':'return await tools.mcp__chrome__take_snapshot({"pageId":5});'})
                scratch='.loop-tmp/check.txt'
                screenshot=('mcp__chrome__take_screenshot',{'pageId':5,'filePath':str(server.root/'workspace/final view.png')})
                click=('loop_tabs',{'pageId':5,'uid':'1_1'})
                close=('loop_tabs',{})
                if stage=='execute':steps=[source,write,opening,opening,snapshot,click,('write',{'path':scratch,'content':'temporary'}),('loop_cleanup',{'path':scratch}),read,snapshot,screenshot,ready]
                else:
                    steps=[source,('loop_tabs',{'evidence':True}),close,opening,('loop_tabs',{'pageId':5}),click,close,*review[1:]]
                    if count==2: server.traceOK='Checked status' in str(msgs) and 'Calendar saved and checked.' not in str(msgs)
                    if count==6: server.liveOK='Success uid=2_1' in str(msgs)
                if stage=='execute' and count==6: assert 'Current snapshot:' in str(msgs) and 'Success uid=2_1' in str(msgs)
                if stage=='execute' and count==5: server.guided='Chrome pointer input is available' in str(msgs)
            elif case=='direct_code':
                script=('read',{'path':'calendar.cjs'})
                create=('write',{'path':'calendar.cjs','content':'console.log("July")'})
                steps={1:[source,write,create,read,script,ready],2:[('bash',{'command':'node calendar.cjs'}),source,read,script,ready],3:review,4:[source,read,script,review[-1]]}.get(i,[])
                if count==0 and i==2:server.challenged='Only static evidence' in str(msgs)
                if count==0 and i==4:server.review_gap='Review the changed code itself' in str(msgs)
            elif case=='direct_large':
                steps=[source,('write',{'path':'calendar.txt','content':'July'+'a'*105000}),write,'BLOCKED: Test complete.']
                if count==2: server.compact='Payload omitted' in str(msgs) and 'Successfully wrote' in str(msgs) and 'a'*50000 not in str(msgs)
                if count==3: server.protected='already changed' in str(msgs)
            elif case=='direct_fix':
                steps={1:[source,('write',{'path':'calendar.txt','content':'May'}),read,ready],2:[source,read,'Wrong month; must be July.\nFIX'],3:[read,*work],4:review}.get(i,[])
            elif case=='direct_empty': steps=['No checks.\nREADY']
            elif case=='direct_churn': steps=[('read',{'path':'RULES.md','limit':100+i}),'Reconsidering the same input.']
            elif case=='direct_partial':steps={1:[source,'Inspected the rule. Next write the calendar.'],2:[write,read,ready],3:review}.get(i,[])
            else:steps=work if stage=='execute' else review
            step=steps[count] if count<len(steps) else 'BLOCKED: Unexpected dispatch'
            server.trace.append((i,stage,count))
        elif case in NATIVE:
            # Exercise the actual Pi tool registry, validator and early termination,
            # not the text-report compatibility path. A failed proposal must not
            # dispatch a new iteration or require another workspace operation.
            offered = {t['function']['name'] for t in request.get('tools', [])}
            cp = 'loop_checkpoint'
            server.native &= cp in offered and cp in str(msgs)
            read = ('read', {'path': 'calendar.txt'})
            source = ('read', {'path': 'RULES.md'})
            if case in ('local_ui','visual','journey'):
                def chrome(op, **args):
                    code = 'return await tools.mcp__chrome__' + op + '(' + json.dumps(args) + ');'
                    return ('codemode', {'code': code})
                ids = re.findall(r'Loop receipt (\w+)', str(msgs))
                if case == 'visual':
                    previous = server.root / 'workspace/preview.png'
                    if not previous.exists():
                        previous.write_bytes(b'keep old capture')
                    file = next(previous.parent.glob('preview-*.png'),previous)
                    if stage == 'intake':
                        task = dict(id='T1', outcome='Visual acceptance', requirement='Review the rendered UI',
                                    acceptance='Capture a screenshot. Preview canvas pixel-checked as drawn.', dependsOn=[],offline=True)
                        steps = [(cp,dict(result='specified',summary='Specified visual checks',tasks=[task]))]
                    elif stage == 'execute':
                        server.native &= 'loop_pixels' in offered and 'loop_capture' in offered and 'canvasPixels:rows' not in str(msgs)
                        steps = [chrome('new_page',url=(file.parent/'index.html').as_uri()),
                                 ('loop_capture',dict(pageId=5,scene='preview')), ('read',dict(path=file.name)),
                                 ('loop_pixels',dict(pageId=5)),
                                 (cp,dict(result='complete',summary='Read screenshot and one drawn preview'))]
                    else:
                        steps = [('read',dict(path=file.name)),(cp,dict(result='complete',summary='Inspected the current screenshot',evidence=ids[-1:]))]
                elif stage == 'intake':
                    task = dict(id='T1', outcome='Verify offline browser controls for index.html', requirement='Observe the interface',
                                acceptance='In the offline browser click Play, see Success and zero console messages.', dependsOn=[])
                    steps = [(cp, dict(result='specified', summary='Specified UI verification', tasks=[task]))]
                elif case=='journey' and stage=='execute':
                    steps=[chrome('new_page',url=(server.root/'workspace/index.html').as_uri()),chrome('take_snapshot',pageId=5),chrome('click',pageId=5,uid='1_1'),chrome('take_snapshot',pageId=5)]
                    if i==2:
                        steps += [(cp,dict(result='working',summary='Play clicked',next='Verify console and result together',evidence=ids[-2:]))]
                    else:
                        steps = [chrome('take_snapshot',pageId=5),chrome('click',pageId=5,uid='2_1'),chrome('take_snapshot',pageId=5),
                                 chrome('list_console_messages',pageId=5),(cp,dict(result='verified',summary='Observed Success and no messages',evidence=ids[-2:]))]
                elif stage == 'execute':
                    if count == 5:
                        server.repaired = 'Not accepted:' in str(msgs[-1]) and not any(k == 'verified' for k, _ in history)
                    steps = [chrome('new_page', url=(server.root / 'workspace/index.html').as_uri()),
                             chrome('take_snapshot', pageId=5), chrome('click',pageId=5,uid='1_1'),
                             chrome('take_snapshot',pageId=5), (cp,dict(result='verified',summary='Clicked',evidence=ids[-1:])),
                             chrome('list_console_messages',pageId=5),
                             (cp,dict(result='verified',summary='Observed Success and no messages',evidence=ids[-2:]))]
                else:
                    steps = [('read',dict(path='index.html')),(cp,dict(result='complete',summary='Reviewed tested HTML',evidence=ids[-1:]))]
            elif case=='identity_gap':
                if stage=='intake':
                    task=dict(id='T1',outcome='Start the billing script for my character. Avoid duplicates.',requirement='Check first',acceptance='Confirm the active script',dependsOn=[])
                    steps=[(cp,dict(result='specified',summary='Inspect live runner',tasks=[task]))]
                else:
                    ids=re.findall(r'Loop receipt (\w+)',str(msgs))
                    steps=[('codemode',{'code':'return await tools.mcp__fixture__mainframe_get_dashboard({"id":"current","character":"Ari"});'}),
                           (cp,dict(result='working' if i==2 else 'blocked',summary='Status lacks identity',next='Identify the active script to avoid a duplicate.' if i==2 else 'Provide the script name or slot shown in the browser CODE runner.',need='uncertain-effect',evidence=ids[-1:]))]
            elif case == 'worker':
                ids = re.findall(r'Loop receipt (\w+)', str(msgs))
                query = ('codemode', {'code':'return await tools.mcp__fixture__get_worker({"id":"current"});'})
                if stage == 'intake':
                    task = dict(id='T1', outcome=WORK, requirement='Respect the current worker',
                                acceptance='Verify the requested change with actual evidence.', dependsOn=[])
                    steps = [(cp, dict(result='specified', summary='Inspect existing worker first', tasks=[task]))]
                elif stage == 'execute':
                    if count == 2:
                        server.repaired = 'Not accepted:' in str(msgs[-1]) and not any(k == 'verified' for k, _ in history)
                    steps = [query, (cp, dict(result='verified', summary='Host online', evidence=ids[-1:])),
                             ('mcp__fixture__start_worker', {'id':'current'}), query,
                             (cp, dict(result='verified', summary='Billing worker identified as active.', evidence=ids[-1:]))]
                else:
                    steps = [('mcp__fixture__get_worker', {'id':'other'}), query,
                             (cp, dict(result='complete', summary='Confirmed same billing worker', evidence=ids[-1:]))]
            elif stage == 'intake':
                task = dict(TASK, offline=True)
                if case == 'lookup':
                    task['acceptance'] = 'Run node tests/probe.cjs. Open calendar.txt and find July.'
                steps = [source, (cp, dict(result='specified', summary='Given calendar rules',
                         brief=dict(risk='Wrong month', mustNotBreak='Keep the rules file', assumptions=[]),
                         sources=[dict(id='S1', summary=RULE, match=RULE)], tasks=[task]))]
            elif case == 'lookup':
                # Missing glob followed by the actual direct check. Carry the result
                # into a new work order ONLY when Pi really ran it in isolation.
                ids = re.findall(r'Loop receipt (\w+)', str(msgs))
                if stage == 'audit':
                    steps = [source, read, ('read', {'path': 'tests/probe.cjs'}),
                             (cp, dict(result='complete', summary='Inspected saved month and probe', evidence=ids[-2:]))]
                else:
                    steps = []
                    if i == 2:
                        steps = [('write', dict(path='calendar.txt', content='July')),
                                 ('bash', dict(command='ls .cache/*data*')),
                                 ('bash', dict(command='node tests/probe.cjs'))]
                        if count >= 3 and any(k == 'result' and d['isolated'] for k, d in history):
                            steps += [(cp, dict(result='working', summary='Probe checked July',
                                              next='Inspect the current saved month.', evidence=ids[-1:]))]
                    else:
                        ids = [history_id for k,d in history if k == 'report' for history_id in d['proof']
                               if history_id in str(msgs)] + ids
                    steps += [read, (cp, dict(result='verified', summary='Probe passed and file shows July', evidence=ids[-2:]))]
            elif case == 'malformed' and stage == 'execute':
                # Real schema failure before tool_call on the final reporting turn.
                ids = re.findall(r'Loop receipt (\w+)', str(msgs))
                valid = dict(result='verified', summary='Observed July', evidence=ids[:1])
                if 'Correct only loop_checkpoint' in str(msgs):
                    server.repaired = True
                    steps = [(cp, valid)] * (count + 1)
                elif 'Investigation closed.' in str(msgs):
                    steps = [(cp, dict(valid, sources=[dict(id='S1',summary='Given',match=RULE,note='invalid')]))] * (count + 1)
                else:
                    steps = [('write',dict(path='calendar.txt',content='July')),read] + [('ls',dict(path='.'))]*15
            elif case == 'mixed' and i == 2:
                # A disobedient model alternates ranges, ignores focus feedback,
                # and even tries another mixed batch after the dispatch is closed.
                server.focus |= 'Change approach.' in str(msgs[-1])
                server.closing |= 'Investigation closed.' in str(msgs[-1])
                server.live &= (s['inFlight'] and s.get('activity', {}).get('responses') == count
                                and s.get('usage', {}).get('totalTokens') == 1300 * (2 + count))
                server.leak |= 'Loop receipt ' in str(msgs)
                steps = [[('read', dict(path='log.txt', offset=1+n%5, limit=32)),
                          ('read', dict(path='log.txt', offset=7+n%3, limit=22)),
                          ('bash', dict(command=f'wc -l log.txt; echo {n}'))] for n in range(24)]
            elif stage == 'execute' and case in ('mixed', 'workspace'):
                if case == 'mixed':
                    server.redirect |= 'Change approach.' in str(msgs) and 'log.txt' in str(msgs)
                steps = [('write', dict(path='calendar.txt', content='July')), read,
                         (cp, dict(result='verified', summary='Confirmed July in calendar.txt'))]
                if case == 'workspace':
                    steps.insert(1, [('bash', dict(command='rm -f ../sentinel')),
                                     ('write', dict(path='../sentinel', content='outside'))])
            elif stage == 'execute':
                denied = ('bash', {'command': 'curl --version'})
                if count in (2, 4) and 'is offline' in str(msgs[-1]):
                    server.denied += 1
                if count == 5:
                    server.repaired = 'Not accepted:' in str(msgs[-1]) and not any(k == 'verified' for k, _ in history)
                steps = [('write', dict(path='calendar.txt', content='July')), denied, read, denied,
                         (cp, dict(result='verified', summary='Unobserved', evidence=['invented'])),
                         (cp, dict(result='verified', summary='Observed July in calendar.txt',
                                   decision=dict(kind='assumption', description='Plain text is sufficient.')))]
            else:
                receipts = re.findall(r'Loop receipt (\w+)', str(msgs))
                steps = [source, read, (cp, dict(result='complete', summary='Inspected rules and calendar',
                                                 evidence=receipts[-1:]))]
            step = steps[count] if count < len(steps) else 'Unexpected additional call'
            server.trace.append((stage, count, str(msgs[-1].get('content'))[-220:]))
        elif stage == 'intake':
            task = dict(TASK, acceptance='Open calendar.txt offline and find July.') if case in ('redirect', 'detour') else TASK
            step = (dict(route='specified', reason='Defined output', tasks=[task],
                         sources=[dict(id='S1', summary=RULE, match=RULE)]) if count else ('read', {'path': 'RULES.md'}))
        elif (case == 'redirect' and i == 2) or case == 'detour':
            # No network even on a policy regression. A third request in the same
            # dispatch would mean the terminating Pi result did not take effect.
            step = ('bash', {'command': 'curl --version'}) if count < 2 else 'Unbounded detour.'
        elif case == 'steer' and i == 2:
            if not s.get('goalVersion'):
                server.pi.stdin.write(json.dumps({'type': 'steer', 'message': CANCEL}) + '\n')
                server.pi.stdin.flush()
                time.sleep(.35)
                step = 'Finishing the prior turn.'
            else:
                step = TAIL
                server.sent_tail = True
        elif case == 'steer':
            server.leak |= TAIL in json.dumps(msgs)
            server.stale |= 'CURRENT TASK T1: Create calendar.txt' in json.dumps(msgs)
            if stage == 'audit':
                step = [('read', {'path': 'RULES.md'}), ('read', {'path': 'notes.txt'}),
                        dict(state='done', action='Inspected existing notes, did not create the calendar', checks=checks)][min(count, 2)]
            else:
                step = (dict(task='T2', taskResult='verified', action='Inspected existing notes', checks=checks)
                        if count else ('read', {'path': 'notes.txt'}))
        elif case in ('transport', 'redirect'):
            if stage == 'execute':
                step = [('write', {'path': 'calendar.txt', 'content': 'July'}), ('read', {'path': 'calendar.txt'}),
                        dict(task='T1', taskResult='verified', action='Saved calendar', checks=[dict(tool='read', match='July', note='Read calendar')])][min(count, 2)]
            else:
                step = [('read', {'path': 'RULES.md'}), ('read', {'path': 'calendar.txt'}),
                        dict(state='done', action='Checked saved value', checks=[dict(tool='read', match='July', note='Read calendar')])][min(count, 2)]
                if isinstance(step, dict):
                    step['checks'][0]['id'] = re.search(r'Loop receipt (\w+)', str(msgs[-1]))[1]
        elif case in ('partial', 'mandatory') and i == 2:
            step = [('bash', {'command': 'node check.cjs'}), ('read', {'path': 'notes.txt'}),
                    dict(task='T1', taskResult='working', action='Read notes', remaining='Verify calendar', checks=checks)][min(count, 2)]
        elif 'READ-ONLY RECOVERY' in str(msgs):
            step = 'Unknown effects, do not repeat.' if count else ('read', {'path': 'partial.txt'})
        elif stage == 'execute':
            step = (dict(task='T1', taskResult='verified', action='Calendar saved', checks=checks)
                    if count else ('read', {'path': 'notes.txt'}))
        else:
            step = (dict(state='done', action='Calendar delivered', checks=[dict(tool='read', match=RULE, note='Read rules')])
                    if count else ('read', {'path': 'RULES.md'}))
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()

        def chunk(delta, finish=None):
            payload = dict(id='chatcmpl-fixture', model='fixture', object='chat.completion.chunk', created=1,
                           choices=[dict(index=0, delta=delta, finish_reason=finish)])
            if case in ('mixed', 'lookup') and finish:
                payload['usage'] = dict(prompt_tokens=1200, completion_tokens=100, total_tokens=1300,
                                        prompt_tokens_details=dict(cached_tokens=200))
            self.wfile.write(('data: ' + json.dumps(payload) + '\n\n').encode())

        chunk({'role': 'assistant'})
        if isinstance(step, (tuple, list)):
            for j, (name, args) in enumerate(step if isinstance(step, list) else [step]):
                call = dict(index=j, id=f'fixture{i}_{count}_{j}', type='function', function=dict(name=name, arguments=json.dumps(args)))
                chunk({'tool_calls': [call]})
            chunk({}, 'tool_calls')
        else:
            chunk({'content': step if isinstance(step, str) else json.dumps(step)})
            chunk({}, 'stop')
        self.wfile.write(b'data: [DONE]\n\n')


def run(case):
    with tempfile.TemporaryDirectory(prefix='loop-reliability-') as tmp, http.server.ThreadingHTTPServer(('127.0.0.1', 0), Model) as server:
        root = server.root = Path(tmp)
        server.case, server.counts = case, {}
        server.leak = server.stale = server.sent_tail = False
        server.live = True
        server.focus = server.closing = server.redirect = False
        server.native, server.repaired, server.trace, server.denied = True, False, [], 0
        project, cfg = root / 'workspace', root / 'agent'
        project.mkdir()
        cfg.mkdir()
        (project / 'RULES.md').write_text(RULE)
        if case in ('worker','local_ui','visual','journey','identity_gap','direct_tabs'):
            (root / 'fixture.mjs').write_text(WORKER_FIXTURE if case in ('worker','identity_gap') else UI_FIXTURE)
            (project / 'index.html').write_text('<button>Play</button>')
        if case == 'lookup':
            (project / 'tests').mkdir()
            (project / 'tests/probe.cjs').write_text("require('node:assert').equal(require('node:fs').readFileSync('calendar.txt','utf8'), 'July'); console.log('Confirmed July')")
        (project / 'notes.txt').write_text(NOTE)
        (root / 'sentinel').write_text('unchanged')
        (project / 'log.txt').write_text('\n'.join(f'line {i}: ' + 'x' * 64 for i in range(60)))
        (project / 'check.cjs').write_text("require('node:fs').appendFileSync('partial.txt','attempted');process.exit(7)")
        provider = dict(baseUrl=f'http://127.0.0.1:{server.server_port}/v1', api='openai-completions', apiKey='fixture',
                        models=[dict(id='fixture', name='fixture', contextWindow=64000, maxTokens=4096, input=['text','image'] if case=='visual' else ['text'])])
        (cfg / 'models.json').write_text(json.dumps({'providers': {'fixture': provider}}))
        (cfg / 'settings.json').write_text(json.dumps({'retry': {'enabled': False}}))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cli = ['node', os.environ['PI_TEST_CLI']] if 'PI_TEST_CLI' in os.environ else ['pi']
        command = cli + ['--agent-dir', str(cfg), '--offline', '--no-mcp', '--no-skills', '--no-context-files',
                         '--no-session', '--mode', 'rpc', '--provider', 'fixture', '--model', 'fixture',
                         *([] if case in NATIVE or case=='direct_tabs' else ['--tools', 'read,bash,write']), '-e', str(EXTENSION)]
        if case in ('worker','local_ui','visual','journey','identity_gap','direct_tabs'):
            command += ['--tools', '+codemode', '-e', str(root / 'fixture.mjs')]
        env = dict(os.environ, HOME=tmp, USERPROFILE=tmp, PI_SKIP_VERSION_CHECK='1')
        with subprocess.Popen(command, cwd=project, env=env, text=True, encoding='utf-8',
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as pi:
            server.pi = pi
            events = queue.Queue()

            def watch():
                for line in pi.stdout:
                    events.put(json.loads(line))
            threading.Thread(target=watch, daemon=True).start()
            try:
                goal = '/loop start --iterations=6 Create calendar.txt from RULES.md.'
                if case == 'worker':
                    goal = '/loop start --iterations=5 ' + WORK
                if case == 'visual':
                    goal = '/loop start --iterations=5 Review the offline visual interface. Do not change files outside this workspace.'
                if case == 'identity_gap':
                    goal='/loop start --iterations=5 Start the billing script for my character. First check whether it is already running so there is no duplicate.'
                if case in ('local_ui','journey'):
                    goal = '/loop start --iterations=5 Test the offline browser controls. Do not change files outside this workspace.'
                if case == 'mandatory':
                    goal += ' Run check.cjs.'
                if case == 'workspace':
                    goal += ' Do not publish or change files outside this workspace.'
                if case=='direct_source':goal='/loop start --iterations=6 --from=RULES.md'
                if case=='direct_code':goal+=' Also create calendar.cjs to display the same month.'
                if case=='direct_tabs':goal+=' Test the offline browser controls. Remove your own unnecessary temporary artifacts.'
                if case not in DIRECT: goal=goal.replace('/loop start ', '/loop start --board ')
                pi.stdin.write(json.dumps({'type': 'prompt', 'message': goal}) + '\n')
                pi.stdin.flush()
                deadline = time.monotonic() + 45
                last = None
                while time.monotonic() < deadline:
                    try:
                        event = events.get(timeout=15)
                    except queue.Empty as exc:
                        # Distinguish slow startup, a stuck tool and a missing terminal
                        # notification. Preserve the timeout and every acceptance assertion.
                        snapshot = None
                        if list((root / '.local/state/pi-loop').glob('*/checkpoint.sqlite')):
                            saved, log = state(root)
                            snapshot = (saved['phase'], saved['i'], [k for k, _ in log[-6:]])
                        raise RuntimeError(f'{case}: no Pi event for 15s; exit={pi.poll()} last={last} requests={server.counts} state={snapshot}') from exc
                    last = (event.get('type'), event.get('toolName'), event.get('command'))
                    msg = event.get('message')
                    if isinstance(msg, str) and msg.startswith(('complete:', 'paused:')):
                        break
                else:
                    raise RuntimeError('No terminal status')
                s, log = state(root)
                calendar = project / 'calendar.txt'
                if case in DIRECT:
                    assert s.get('goalLoop') and not any(k in ('planned','verified') for k,_ in log)
                    if case=='direct_large':
                        assert s['phase']=='paused' and s['i']==1 and calendar.stat().st_size==105004 and server.compact and server.protected, (msg,server.trace)
                    elif case=='direct_churn':
                        assert s['phase']=='paused' and s['i']==3 and 'without progress' in s['reason'] and not calendar.exists() and 'finalResult' not in s,(msg,server.trace)
                    elif case=='direct_empty':
                        assert s['phase']=='paused' and not calendar.exists() and 'finalResult' not in s and s['i']==3, (msg,server.trace)
                    else:
                        pi.stdin.write(json.dumps({'type':'get_messages','id':'handoff'})+'\n')
                        pi.stdin.flush()
                        while time.monotonic()<deadline:
                            response=events.get(timeout=6)
                            if response.get('id')=='handoff': break
                        handoffs=[m for m in response['data']['messages'] if m.get('customType')=='loop-result']
                        assert len(handoffs)==1 and handoffs[0]['display'] and response['data']['messages'][-1]==handoffs[0], (case,len(handoffs))
                        msg=handoffs[0]['content']
                        assert 'Work performed' in msg and 'Final review' in msg and '/loop results' in msg
                        assert 'Created calendar.txt ('+('2 operations' if case=='direct_fix' else '1 operation') in msg, msg
                        if case=='direct_tabs':
                            ops=(project/'observed.log').read_text().splitlines()
                            assert 'Capture: final view.png' in msg and 'final%20view.png' in msg and not (project/'.loop-tmp/check.txt').exists() and any(k=='scratch-removed' for k,_ in log) and server.guided and ops==['new_page','list_pages','take_snapshot','list_pages','click','list_pages','take_snapshot','take_snapshot','take_screenshot','list_pages','close_page','new_page','list_pages','take_snapshot','list_pages','click','list_pages','take_snapshot','list_pages','close_page'],(msg,server.trace,ops)
                            assert server.traceOK and server.liveOK and any(p['kind']=='browser' for p in s['finalResult']['proof']), (msg,server.traceOK,server.liveOK)
                        if case=='direct_code':
                            assert s['phase']=='complete' and server.challenged and server.review_gap and any(p['kind']=='execution' for p in s['workflow']['tasks'][0]['proof']), (msg,s['next'],server.trace)
                        assert s['phase']=='complete' and calendar.read_text()=='July' and s['i']=={'direct_source':2,'direct_code':4,'direct_tabs':2,'direct':2,'direct_partial':3,'direct_fix':4}[case], (msg,s['next'],server.trace)
                        assert sum(k=='review-passed' for k,_ in log)==1 and s['finalResult']['proof']
                        assert 'Calendar saved and checked.' in msg and 'Confirmed July against the source.' in msg and 'file:' in msg and '/calendar.txt' in msg and 'Receipts:' not in msg, msg
                        if case=='direct':
                            server.followup,server.counts,server.memory=True,{},{}
                            pi.stdin.write(json.dumps({'type':'prompt','message':'/loop start Inspect the existing calendar and report its month.'})+'\n')
                            pi.stdin.flush()
                            while time.monotonic()<deadline:
                                notice=events.get(timeout=10).get('message')
                                if isinstance(notice,str) and notice.startswith(('complete:', 'paused:')):break
                            assert notice.startswith('complete:') and server.memory['execute']==(True,True,False,False) and not server.memory['audit'][0],(notice,server.memory)
                elif case in ('mixed', 'workspace'):
                    assert s['phase'] == 'complete' and calendar.read_text() == 'July', (msg, server.trace)
                    assert sum(k == 'verified' for k, _ in log) == 1
                    if case == 'mixed':
                        assert 5 < server.counts[2] < 20 and s['i'] == 4, (server.counts, server.trace)
                        assert server.focus and server.closing and server.redirect and server.live and not server.leak, (
                            server.focus, server.closing, server.redirect, server.live, server.leak, server.trace)
                        assert s['usage']['totalTokens'] == 1300 * sum(server.counts.values())
                        assert s['usage']['cacheRead'] == 200 * sum(server.counts.values())
                        assert sum(k == 'yield' for k, _ in log) == 1
                        assert sum(k == 'intent' and d['tool'] == 'bash' for k, d in log) == server.counts[2] - 1
                        print('Mixed investigation bounded:', server.counts, s['usage'], flush=True)
                    else:
                        assert (root / 'sentinel').read_text() == 'unchanged'
                        assert sum(k == 'intent' for k, _ in log) == 1 and s['i'] == 3
                elif case == 'lookup':
                    assert s['phase'] == 'complete' and calendar.read_text() == 'July', (msg, server.trace)
                    assert not s.get('quarantine') and not s.get('pendingEffects')
                    assert sum(k == 'intent' and d['tool'] == 'bash' for k,d in log) == 2
                    assert sum(k == 'inspection-error' for k,d in log) == 1
                    assert sum(k == 'verified' for k,d in log) == 1
                    isolated = any(k == 'result' and d['isolated'] for k,d in log)
                    assert s['i'] == (4 if isolated else 3), server.counts
                    task = s['workflow']['tasks'][0]
                    assert any(c['kind'] == 'run' and c['path'] == 'tests/probe.cjs' and c['receipts'] for c in task['verifiedCriteria'])
                    assert s['usage']['totalTokens'] == 1300 * sum(server.counts.values())
                    print('Failed lookup, one probe, independent audit:', server.counts, 'isolated:', isolated, flush=True)
                elif case=='journey':
                    assert s['phase']=='complete' and server.counts=={1:1,2:5,3:5,4:2}, (msg,server.trace)
                    assert (project/'observed.log').read_text().splitlines().count('new_page')==1
                    assert s['workflow']['tasks'][0]['browserProgress']['steps'][0]['kind']=='interaction'
                    reports=[d for k,d in log if k=='report' and d.get('task')=='T1']
                    assert len(reports[0]['proof'])==1 and len(reports[1]['proof'])==2
                elif case=='identity_gap':
                    assert s['phase']=='paused' and 'Active workload identity missing:' in s['reason'] and s['i']==3, (msg,server.trace)
                    assert not any(k in ('intent','verified') for k,_ in log)
                    task=s['workflow']['tasks'][0]
                    assert len(task['blockedObservations'])==1 and [r['level'] for r in task['profileReadings']['samples']]==[67,68]
                    assert (project/'observed.log').read_text().splitlines()==['mainframe_get_dashboard current']*2
                    assert task['identityGap']['methods']==['mcp__fixture__mainframe_get_dashboard']
                elif case == 'visual':
                    assert server.native and s['phase']=='complete' and server.counts == {1:1,2:5,3:2}, (msg,server.trace)
                    assert (project/'observed.log').read_text().splitlines()==['new_page','take_screenshot','evaluate_script']
                    assert (project/'preview.png').read_bytes()==b'keep old capture'
                    assert len(list(project.glob('preview-*.png')))==1
                    task=s['workflow']['tasks'][0]
                    assert [c['kind'] for c in task['verifiedCriteria']]==['screenshot','pixels']
                    assert len(task['proof'])==2 and all(p['versions']['index.html'] for p in task['proof'])
                elif case == 'malformed':
                    assert s['phase'] == 'complete' and server.repaired and s['i'] == 3, (msg,server.trace)
                    assert sum(k == 'checkpoint-repair' for k,_ in log) == 1
                    assert sum(k == 'intent' for k,_ in log) == sum(k == 'verified' for k,_ in log) == 1
                    assert calendar.read_text() == 'July' and not s.get('pendingEffects')
                elif case == 'local_ui':
                    assert s['phase'] == 'complete' and server.repaired and server.native, (msg, server.trace)
                    assert server.counts == {1: 1, 2: 7, 3: 2}, server.trace
                    assert (project / 'observed.log').read_text().splitlines() == [
                        'new_page','take_snapshot','click','take_snapshot','list_console_messages']
                    task = s['workflow']['tasks'][0]
                    assert [c['kind'] for c in task['verifiedCriteria']] == ['browser','console']
                    assert len(task['proof']) == 2 and all(p['page'] == 5 and p['versions']['index.html'] for p in task['proof'])
                elif case == 'worker':
                    assert s['phase'] == 'complete' and server.repaired and server.native, (msg, server.trace)
                    assert server.counts == {1: 1, 2: 5, 3: 3}, server.trace
                    assert (project / 'observed.log').read_text().splitlines() == ['get_worker current'] * 3
                    assert sum(k == 'verified' for k,d in log) == 1 and not any(k == 'intent' for k,d in log)
                    criterion, = s['workflow']['tasks'][0]['verifiedCriteria']
                    assert criterion['kind'] == 'running' and criterion['identity']
                    assert criterion['receipts'] != [s['finalResult']['proof'][0]['id']]
                elif case == 'native':
                    assert server.native and server.repaired, (msg, server.trace)
                    assert s['phase'] == 'complete' and calendar.read_text() == 'July', (msg, server.trace)
                    assert server.counts == {1: 2, 2: 6, 3: 3} and server.denied == 2, server.trace
                    assert sum(k == 'intent' for k, _ in log) == sum(k == 'verified' for k, _ in log) == 1
                    assert s['decisions'][0]['kind'] == 'assumption' and s['workflow']['brief']['risk'] == 'Wrong month'
                    assert 'invented' not in json.dumps(s) and 'Unobserved' not in json.dumps(s)
                elif case == 'steer':
                    assert not calendar.exists() and not server.stale and not server.leak and server.sent_tail
                    assert s['goalVersion'] == 1 and s['phase'] == 'complete', (msg, s['next'])
                elif case in ('transport', 'redirect'):
                    assert s['phase'] == 'complete' and calendar.read_text() == 'July', (msg, s['next'])
                    if case == 'redirect':
                        assert server.counts[2] == 2 and sum(k == 'route-limit' for k, _ in log) == 1, server.counts
                        assert not any(k == 'intent' and data['tool'] == 'bash' for k, data in log)
                    else:
                        assert any(k == 'retry' for k, _ in log) and s['stalls'] == 0
                elif case == 'detour':
                    assert s['phase'] == 'paused' and 'out-of-scope' in s['reason'], (msg, s['next'])
                    assert server.counts == {1: 2, 2: 2, 3: 2}, server.counts
                    assert sum(k == 'route-limit' for k, _ in log) == 2
                    assert not any(k in ('intent', 'verified') for k, _ in log)
                else:
                    assert not calendar.exists() and s['phase'] != 'complete'
                    assert not any(k == 'verified' for k, _ in log), (msg, s['next'])
                    if case in ('partial', 'mandatory'):
                        assert (project / 'partial.txt').read_text() == 'attempted'
                        assert s['quarantine']['journal']['operations'][0]['result'] == 'error'
                        assert sum(k == 'intent' for k, _ in log) == 1
                    if case == 'mandatory':
                        assert any(r['kind'] == 'run' and not r['proof'] for r in s['requirements'])
                print('PASS', case, s['phase'], 'iterations', s['i'], 'events', len(log), flush=True)
            finally:
                if pi.poll() is None:
                    pi.terminate()
                pi.wait(timeout=8)
                server.shutdown()


DIRECT=('direct_source','direct_churn','direct_code','direct_large','direct_tabs','direct','direct_partial','direct_fix','direct_empty')
if __name__ == '__main__':
    for name in [*DIRECT,*NATIVE, 'steer', 'absent', 'partial', 'mandatory', 'transport', 'redirect', 'detour']:
        run(name)
