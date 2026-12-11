# A genuine receipt is not a completion test

**Decision:** implement criterion-level completion evidence first. At baseline `f072bcd4f49ad91d347cd9da0a73bda63690f7bd`, a correct quote from a setup guide can close a task whose referenced helper actually fails. The missing control is coverage, not persistence or another planning agent. Keep `/loop start GOAL` and the uncapped default. [Roadmap](LOOP_ROADMAP.md) specifies the smallest change and rejection tests; [evaluation](LOOP_EVALS.md) grades the resulting workspace, not the eloquence of the checkpoint.

## Baseline: controller versus instructions

Recent history matters: `8a7b8c2` already hardened interruption, stale evidence and persistence; `ff84f56` adjusted regression testing; the two latest commits document installation. Baseline unit suite: 16 passing. This is not a proposal to add receipts or crash checkpoints from scratch.

|Stage|What the code enforces|What still depends on the agent|
|---|---|---|
|Start and plan (`controller.mjs`, `core.mjs:start`)|Start checks idle/ownership and optional limits, initializes a persisted user goal and placeholder plan. Scheduling dispatches a loop turn. The first accepted scope and criteria replace placeholders; later reports update plan and next step, not those original criteria.|Decompose the whole goal, preserve constraints, and interpret later clarifications consistently. A frozen prose field is not a list of verified obligations.|
|Tools and verification (`tool_call`, `tool_result`, `finish`)|Recognized consequential calls are gated; potentially mutating batches invalidate earlier receipts. Checks must name a tool and match a substring in an eligible result. Compact evidence keeps a digest and agent-written note.|Select a meaningful observation and say accurately what it establishes. Neither matching text nor a different digest proves a behavioral change; the action gate is not a general sandbox.|
|Continuation and terminal decisions (`agent_settled`, `finish`)|Parse final JSON, persist then schedule if active. No new digest increments stalls; recovery guidance after two, pause after four. Budgets can pause. `done` needs evidence but not one check per obligation; `blocked` can pause without checks.|Try a materially different method, distinguish infrastructure failure from missing authority, and check every criterion before stopping.|
|Pause, interruption, resume|Controller interrupts/drains, checks ownership and fails closed on persistence errors. Resume requires a paused run with budget, retains clarifications and gates non-inspection tools until a receipt. Checkpoint carries goal, scope, criteria, plan, next, bounded action/evidence history and budget across contexts.|Inspect the *affected object*. A qualifying unrelated read also clears `inspectFirst`. A checkpoint is an intent record, not proof the user has not since edited the workspace. Re-read affected paths and re-run invalidated checks rather than replaying a pending command.|

## Two disposable counterexamples

Using the baseline controller-test mock, start an uncapped run against a temporary `GUIDE` containing `Setup: run helper.mjs` and `helper.mjs` containing `process.exit(9)`. Request verification of both guide and successful helper execution. Dispatch the normal controller events and settle with all required report fields. Reproduce from the repository root with Bash, Git and Node; only a new temporary directory is written. The first 19 lines import the baseline controller and define its test fixture.

**Post-baseline check (`1149928`):** Running the recipe below with only `base` changed reproduced all three outcomes. This revision accepts longer report fields and gives specific reasons for rejected checks. Neither change requires a receipt for each criterion or evidence for a blocker. The results describe controller decisions, not model error rates.

```bash
set -e
base=f072bcd4f49ad91d347cd9da0a73bda63690f7bd
d=$(mktemp -d)
git archive "$base" controller.mjs core.mjs controller.test.mjs | tar -x -C "$d"
cd "$d"
printf 'Setup: run helper.mjs\n' > GUIDE
printf 'process.exit(9)\n' > helper.mjs
rc=0; node helper.mjs || rc=$?; test "$rc" = 9
head -19 controller.test.mjs > probe.mjs
cat >> probe.mjs <<'JS'
import {readFileSync} from 'node:fs';
for (const [mode,phase] of Object.entries({partial:'complete','no-receipt':'active',blocked:'paused'})) test(mode,async t=>{
  const f=fixture(t); await f.cmd('start Verify GUIDE and that helper.mjs succeeds'); await f.enter();
  const checks=[];
  if(mode==='partial') { f.batch(['read'],[readFileSync('GUIDE','utf8')]); checks.push({tool:'read',match:'run helper.mjs',note:'GUIDE'}); }
  const r={state:mode==='blocked'?'blocked':'done',scope:'setup',criteria:'verify guide AND working helper',plan:'inspect both',action:'review guide',next:mode==='blocked'?'Need user to provide guide':'none',checks};
  f.emit('message_end',{message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:JSON.stringify(r)}]}}); f.emit('agent_settled');
  assert.equal(f.state.phase,phase); assert.equal(f.state.stalls,mode==='no-receipt'?1:0);
});
JS
node --test probe.mjs
```

1. Return a genuine guide read and cite its substring in `done`: controller marks complete, zero stalls. Executing the helper independently exits 9. Control: same terminal claim without a receipt stays active, one stall. Authenticity works; coverage fails.
2. Fresh run, same files: settle with `blocked`, no checks, asking the user to supply the existing guide. Controller pauses immediately, zero stalls. This is an unsupported request for intervention, not stale evidence. Do **not** infer that permission requests should need a failed unauthorized attempt.

**Revision check:** Running the recipe above with only `base=1149928` changed reproduced all three terminal-state outcomes and stall counts. This recheck covers those probes only; the baseline suite and broader baseline findings are not attributed to the newer revision.

These are existence proofs from scripted dispatch, not frequency estimates, RPC integration results, or evidence that a particular model would choose either report.

## What primary sources support — and where transfer stops

- **Engineering experience:** [Anthropic, Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) describes feature lists, incremental work, startup inspection and end-to-end browser checks. Transfer the distinction between feature status and observed behavior, not a second initializer by default. A checklist authored by the same model can omit the hard requirement.
- **Evaluation guidance:** [Anthropic, Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents) distinguishes transcript from outcome and discusses multiple trials and graders. [SWE-bench grading source](https://github.com/SWE-bench/SWE-bench/blob/main/swebench/harness/grading.py) concretely separates fail-to-pass from pass-to-pass cases. Use both an external target and regression oracle. A green suite with no relevant case is not success; neither source supplies a grader for whether a game feels playable.
- **Engineering experience:** [OpenAI, Harness engineering](https://openai.com/index/harness-engineering/) makes application behavior inspectable to agents; [Codex execution plans](https://developers.openai.com/cookbook/articles/codex_exec_plans/) record progress, decisions and acceptance scenarios for handoff. Preserve criteria and decision changes rather than entire transcripts. OpenAI's environment is not a controlled comparison showing that more tooling improves this extension.
- **Benchmark evidence:** [SWE-agent paper](https://arxiv.org/abs/2405.15793) reports 12.5% resolved on SWE-bench with a purpose-designed interface. That measures resolved issues, not agent-reported success. It supports evaluating interfaces on outcomes, not attributing the score to any particular checkpoint design or predicting UI-task gains.
- **Working implementation:** [Aider edit loop](https://github.com/Aider-AI/aider/blob/main/aider/coders/base_coder.py) runs lint/test feedback after edits; auto-lint and auto-test have different defaults. Cheap syntax feedback can guide repair but cannot substitute for a behavioral oracle. Running every expensive check after every read is not implied.
- **Architecture counterweight:** [Anthropic, Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) recommends starting simple and describes evaluator/optimizer and parallel patterns when criteria or subtasks separate cleanly. This is design guidance, not proof of a verifier advantage here. Prefer a deterministic external grader first. A read-only independent reviewer might help ambiguous UI acceptance; parallel writers on overlapping files add conflicts, latency and attribution problems. A separate planner must beat a single agent given the same tools and budget.

## Evidence policy and open questions

A command completing proves invocation; a negative control (e.g., the unfixed version fails the assertion) establishes sensitivity; a task-specific oracle connects that assertion to the goal. For a bug fix, reproduce then check the fix and adjacent cases. For a refactor, compare public observations on identical inputs and verify the requested structural change. For a CLI, capture status, output and file effects; for a library, exercise its public API including failure behavior. For UI/game tasks, drive input through the real interface and observe a resulting state transition; a launch screenshot cannot establish interaction. Reserve human judgment for subjective requirements.

Hypothesis: binding obligations to appropriate current observations reduces false completion more cheaply than planner/verifier separation. Unknown: baseline incidence, whether models game criterion granularity or reuse one receipt, and how much extra verification causes unnecessary blocking. Classify failures before escalating: unchanged failing behavior needs a new plan; irrelevant evidence needs a new oracle; suspected flakiness needs a bounded repeat under the same conditions; missing permission needs a human, not a workaround. Compare independent outcomes, interventions and cost on paired tasks before expanding the architecture. No paid model trials were run.
