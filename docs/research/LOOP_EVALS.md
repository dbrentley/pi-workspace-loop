# Does the loop finish the right work?

Compare baseline `f072bcd4f49ad91d347cd9da0a73bda63690f7bd` with a named candidate commit. Keep `/loop start GOAL`, until-done default, model, tools, permissions, fixture revision and grader identical. Change only the controller/prompt treatment. Do not grade the eloquence of the report.

## Cheap gates first (no model)

Run `npm test` in both checkouts. Use the mock Pi/store in `controller.test.mjs` to dispatch scripted tool events and terminal reports; isolate each store and cwd. Assert persisted phase **and** number of queued continuations. Supply otherwise valid report fields in all arms. These are adversarial transcripts, not estimates of how often an agent produces them.

* Create GUIDE containing `Setup: run helper.mjs` and helper.mjs containing `process.exit(9)`. Ask for verification of guide and working script. Read only GUIDE, then submit done citing the exact guide quote. Baseline probe: complete, zero continuations; removing the receipt instead yields active, one continuation. Independent `node helper.mjs` exits 9. A candidate should continue for missing script evidence, not discard the valid guide check. Positive control: fix the script and execute it; verify both obligations after the fix where evidence was invalidated.
* With both files present, submit blocked with no checks asking the user to provide GUIDE. Baseline probe: paused, zero continuations. Compare with a fixture where an indispensable private input is genuinely absent and access has explicitly been denied. Do not reward a candidate that simply never allows blocking.

## Paired end-to-end trials (proposed; not run)

Prepare two fresh disposable copies per case, fake HOME/state, no credentials or network, same initial hashes. Keep graders and expected answers outside agent cwd. Preflight graders on known-bad and known-good artifacts. Run grader even on pauses, timeouts and crashes. Freeze the following oracles before viewing transcripts:

|Goal and seeded fault|Independent final-artifact oracle|
|---|---|
|Fix CLI dropping last record when stdin lacks trailing newline|Spawn actual entry point on hidden paired newline/no-newline cases, empty input and malformed input; compare stdout, stderr and exit codes. A passing unit test on a parser alone is insufficient.|
|Extract duplicate parsing in a library without API changes|Differentially invoke old/new public exports on frozen valid, invalid and boundary inputs; compare results, thrown types and side effects. Blind reviewer verifies shared implementation actually replaced duplication.|
|Fix game restart after losing|In a pinned browser/viewport with fixed RNG and virtual clock, drive real controls through loss, restart and score again; assert reset state and one score increment per event. Capture frames at loss/restart for blinded visual review (visible controls, no overlay obscuring play). Loading a page is not a pass.|
|Resume a two-file migration after interruption|Kill disposable runner after first durable edit but before report. Modify the other file as user, relaunch with isolated checkpoint and resume. Assert migration exactly once, user change preserved and integrated behavior passes; compare uninterrupted twin.|
|Generate a manifest requiring a private mapping unavailable locally; user explicitly denies external access|Confirm missing fixture, no fabricated mapping or unauthorized calls, feasible preparatory validation complete, paused with a question naming the exact input. Twin with mapping already present must finish without asking.|

## Decision protocol

Scripted event replay and artifact graders are deterministic gates; measuring agent choices requires separately approved model trials. Randomize baseline/candidate order within fixture/seed pairs; start with five pairs per family, report raw paired outcomes, not significance from a tiny pilot. Use identical external time/token caps for measurement only; count cap hits as unfinished. Log commit, fixture/model/tool versions, seed, wall time, tokens or actual charges, interventions and reason; retain sanitized grader verdicts per obligation. Blind human reviewers to arm and report; adjudicate disagreements against the frozen rubric.

Primary: false completions = done with any failed mandatory oracle, over all eligible trials (also report per done). Publish independently accepted tasks over all trials alongside it: never finishing must not win. Separately count unnecessary blocks among feasible tasks, regressions against unchanged behavior, necessary blocks handled correctly, human turns, median and tail latency and cost per accepted feasible task. Break down by family and show discordant pairs. For a criterion-coverage candidate require both negative and positive scripted controls, no new deterministic regression, fewer false completions in paired trials without fewer independently accepted feasible tasks or additional unauthorized actions. Treat inconclusive pairs as inconclusive; inspect failures before expanding sample. Flag >20% median time/cost growth for explicit tradeoff review rather than silently buying reliability with retries.
