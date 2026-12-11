# What to implement first

Keep `/loop start GOAL` and the until-done default. Rank by the harm addressed and strength of local evidence, not the number of agents involved. Ratings below are engineering estimates, not measured model effects.

|Rank|Change|Expected benefit|Confidence|Effort|Regression risk|
|---|---|---|---|---|---|
|1|Require coverage of durable obligations at completion|High: catches partial delivery|High for explicit multi-part goals; moderate for broad ones|Medium|Medium: over-specified criteria can trap good work|
|2|Triage unsupported blocker reports|Medium: avoid needless user turns|High for the reproduced false pause; uncertain frequency|Small|Medium: retries at a real permission boundary|
|3|Bind recovery inspection to the affected artifact|Medium: reduce duplicate edits after interruption|Moderate: code gap, not measured incidence|Medium|Medium: incomplete knowledge of shell effects|

### 1. Make the missing check visible

Today `core.mjs:finish` checks receipt authenticity and retains the first non-placeholder criteria string, but one match can still complete a multi-part goal. Start with explicit conjunctive goals: persist small stable criterion IDs, descriptions and expected subject/check kind before terminal evaluation. Preserve the original goal and clarifications. Additions are allowed; don't silently drop or weaken a mandatory item on a later turn. For ambiguous revisions show the conflict rather than silently treating old work as accepted. Map checks to IDs and actual tool subjects; don't accept the same guide quote relabeled as a script execution. Initially support path-based reads and identifiable executions; surface unsupported semantic judgments for review rather than claiming a general proof. Invalidate dependent evidence on mutation, all coverage on unknown effects. Show pending IDs in status and the next turn, no new start flags.

Acceptance: replay the guide/script negative and positive controls in `LOOP_EVALS.md`, including dropping the script ID and submitting the guide receipt twice under different IDs. A working script verified through execution must be able to finish. Reject if partial delivery still completes, or if independent paired grades show fewer feasible tasks actually accepted. This beats another model call: the defect is reproducible with authentic evidence and no reasoning model in the test. The ledger still cannot prove the initial decomposition captured user intent.

### 2. Separate missing prerequisites from permission stops

`core.mjs:finish` pauses immediately for `blocked` with empty checks. Keep unconditional human stops for denied permission, sensitive input and controller safety interrupts. For an ordinary claim of a missing local prerequisite, request a subject-specific existence/access check and exact missing input; allow one safe inspection-only clarification turn before pausing unresolved. Expose whether the pause was verified or uncertain. Never require contacting an external service to prove denial.

Acceptance: available GUIDE must not produce a verified missing-file pause; genuinely absent private mapping with access denied pauses without an external attempt. Reject if genuine boundaries trigger side effects or more user interventions than baseline.

### 3. Inspect effects, not merely something readable

In `controller.mjs:tool_result` any accepted receipt clears `inspectFirst`. Persist a bounded intended target before a known path edit, independent of the model's end-of-turn report. On resume compare current contents/version to expected state; an unrelated read shouldn't unlock replay. For opaque commands record uncertainty, inspect workspace changes and ask if safe reconciliation is impossible. Display the pending target; do not automatically undo user changes.

Acceptance: kill between write and settlement; reading README must not unlock repeating a migration to another file. Reading the affected file and reconciling a user's intervening change should permit completion exactly once. Reject if unrelated inspection still unlocks replay, or reconciliation loses user edits or commonly strands clean resumes.

**Do not build yet:** permanent planner/verifier agents (measure marginal grader gains first), parallel writers in one checkout (conflict and attribution costs), larger default iteration budgets (already uncapped), or a universal command-semantics classifier. Start with criterion coverage, compare against the frozen independent oracles, then decide whether the remaining failures justify more architecture.
