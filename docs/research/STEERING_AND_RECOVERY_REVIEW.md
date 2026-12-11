# 1.4.1: steering, interruption and checkpoint UX self-review

Scope: audit of the reported operator paths (active turn → user input, abort → resume, invalid report → repair, ambiguous file → human review), not a certification of autonomous task quality. Neither user's game was executed or changed.

| Finding | Change / regression coverage |
|---|---|
| The input hook treated native steering like an unrelated takeover. | Persist text clarifications, allow native interactive/RPC steering delivery, retain phase and tool gates. RPC `steer` injects it while the first request is running; the final status must retain the instruction and the fixture must write exactly once. |
| Resume could race `agent_settled` or stay locked on a stale draining flag. | Wait for idle for an explicit resume of a paused checkpoint, then recheck session, run identity/revision, queue and ownership before starting. No automatic resume after restart. |
| Successful operations followed by a malformed execution report looked like a crash. | Track tool call IDs through successful results. An otherwise clean settle can enter inspection-only report repair. No proof is fabricated. Missing tool results, aborts, failed calls and true drift remain conservative. |
| Recovery conflated a mismatch with an unavailable expected file image. A read too large for Pi's output limit could fail to advance indefinitely. | Explain missing fingerprints, real drift or truncated read separately. Offer named manual review; do not hash a truncated excerpt as proof. |
| Acknowledging one named file could clear the unknown-shell-action flag too. | Scope the acknowledgment to the named file first. Other paths and opaque actions still need review. |
| A user-readable preamble before fenced JSON could invalidate the whole checkpoint. Status sounded like no work had happened and omitted the workspace. | Accept a terminal fenced JSON report without relaxing field/evidence validation. Label accepted checkpoints and show cwd. |

Remaining tradeoffs: follow-ups and unrelated prompts still yield control; native steers do not cancel a tool already running. Images can be delivered by Pi but only text is persisted as a clarification. A checkpoint contains intent/evidence, not backups: an older ambiguous edit cannot safely be inferred after the fact. Evidence gates validate what a tool observed, not whether the chosen check demonstrates the user's actual outcome. In particular a source/document read is not a browser playtest. An uncapped run can continue producing novel checks without solving the hardest criterion; use a budget or pause if that cost matters.

Validation: 55 Node tests each on Windows and Linux; 13 real Pi RPC scenarios with a scripted local model on Windows; steering and drift scenarios also passed on Linux. No real-model success-rate estimate.
