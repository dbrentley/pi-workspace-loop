# 1.2: what changed, and what the evidence establishes

**Comparison baseline:** `18a942b` (1.1.0). This is newer than the exploratory research baseline. The tests exercise the extension; they do not change running user goals.

| Scripted input in identical disposable workspaces | 1.1.0 | 1.2 candidate | Independent check |
|---|---|---|---|
| Read `GUIDE`, then claim both guide and initially broken helper are verified | Finished prematurely | Continued, allowed repair, then finished | Execute real `helper.mjs` out of process: baseline exits 9; candidate exits 0 |
| Say an existing `GUIDE` is missing without inspecting it | Paused | Asked for an inspection, then finished after a real read | Check expected guide contents independently of the agent report |

Reproduce with `python evals/compare.py`. Both arms use real Pi RPC and tools and the same deterministic localhost model fixture. The fixture supplies the next action if the controller continues; the test does **not** show that a production model will choose that action. The negative control for a genuinely unavailable prerequisite is separate: a matching observed missing read can justify pausing, and a permission or sensitive-input request doesn't require a speculative access attempt.

## Recovery review

The journal is persisted before a potentially mutating call is dispatched. Storage failure blocks dispatch. For interrupted known paths, an unrelated read does not clear the gate. A write has a predicted content fingerprint; a simple exact edit can have one when a complete, fresh preimage is available. Mismatch or inability to verify the expected edit requires human review, not an automatic replay. Unknown effects are recorded as such. These are cooperative Pi controls, not filesystem transactions or a general shell sandbox.

`rpc-smoke.py recover` kills Pi between the real file write and settlement, resumes after inspecting the target and checks the write count. `rpc-smoke.py drift` changes that target while the process is down, then checks that the user change survives and the controller pauses for review. Additional tests exercise intent-checkpoint failure, multi-step invalidation, explicit clarification/reconciliation and stale or duplicate evidence.

## Decision and limitations

Ship the narrow gates, with no new default budget or mandatory extra model. Preserve the original goal and the existing web-only path. A read receipt proves inspection of a named path, not the truth of its contents. A direct zero-exit invocation is not a feature-quality grade. The ledger cannot enforce a requirement neither the user-facing parser nor the agent identified. Missing-file triage is deliberately narrower than general blocker classification; it must not require unsafe discovery. An opaque shell command can invalidate more evidence than strictly necessary.

The broader five-family, repeated-model evaluation in `LOOP_EVALS.md` is still proposed, **not run**. Do not claim improved general coding success, cost, or model reliability based on these scripted cases. Next experiment: use the same independent graders and workspace snapshots with a small model and a stronger model; compare accepted feasible tasks, false completion, unnecessary blocking, and time/cost per accepted task against 1.1.0 before adding a separate planner or verifier.
