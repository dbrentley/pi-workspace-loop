"""Paired *scripted* Pi trials; identical workspace, permission set and local model.
Requires Git history containing the 1.1.0 baseline. Does not read or mutate live state.
"""
import json, os, pathlib, subprocess, sys, tempfile
root = pathlib.Path(__file__).resolve().parents[1]
baseline = '18a942b'
with tempfile.TemporaryDirectory(prefix='pi-baseline-') as tmp:
    old = pathlib.Path(tmp)
    for f in ('index.ts', 'core.mjs', 'controller.mjs', 'web.mjs'):
        (old/f).write_bytes(subprocess.check_output(['git','show',f'{baseline}:{f}'],cwd=root))
    for case in ('coverage','prerequisite'):
        for label,ext in ((baseline,old),('candidate',root)):
            out=subprocess.check_output([sys.executable,str(root/'rpc-smoke.py'),case],env={**os.environ,'PI_EVAL_COMPARE':'1','PI_EVAL_EXTENSION':str(ext/'index.ts')},text=True,timeout=60)
            row=json.loads(next(l[5:] for l in out.splitlines() if l.startswith('EVAL ')))
            print(json.dumps({'arm':label,**row}),flush=True)
            if label=='candidate':assert row['accepted'] and not row['false_complete'] and not row['unnecessary_block']
            elif case=='coverage':assert row['false_complete']
            else:assert row['unnecessary_block']
