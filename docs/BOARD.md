# Board-mode reference (3.x archive)

These are historical instructions. For 4.x, follow [the current README](../README.md) for installation, cleanup and defaults. The board path is used for existing board checkpoints and explicit `/loop start --board …`. Examples below predate the switch; insert `--board` after `start` to request this behavior.

Give Pi a goal once. `/loop start` inspects what you supplied, works through the necessary tasks, and checks the result in a separate audit. `/loop design` stops at a reviewed specification. Both keep a per-workspace checkpoint. Pi must be running; this is not a daemon. There is **no default time or iteration cap**. Normal provider costs apply.

## What's new in 3.0.9

A request for a runner name is not a request for a file. The loop now respects typed decisions and uncertain effects before scheduling a missing-file inspection. Bare acronyms such as CODE or API no longer count as undeclared files. When a fresh duplicate check lacks workload identity, the pause notice keeps the corresponding status receipts regardless of how the model phrases the next step. This does not identify an unnamed runner or authorize another start.

## Changes in 3.0.8

When an existing runner cannot be identified, the pause notice shows the inconclusive receipts. If the blocked request is an independent operator addition, it can also offer an explicit scope change, for example `/loop resume Cancel T24.`. Use that **only** to withdraw the request, not to retry it. This does not stop the runner, verify the withdrawn task, or skip the remaining audit. Independent constraints such as no deployment and offline testing stay in effect. `/loop results` records the withdrawal separately. Plain resume keeps the request and needs fresh evidence.

## Changes in 3.0.7

- **Refresh the runner, not just the account.** After an explicit resume, the loop prioritizes a fresh annotated read-only runner status, even if that method previously omitted the workload name. If the only evidence is an empty account runtime, it can suggest one same-service refresh before accepting a duplicate-risk blocker. It does not automatically call a service or expand permissions.
- **Explain the missing evidence.** A blocked status-like tool without read-only assurance is distinguished from a start request. Pause notices and `/loop results` distinguish a null account runtime from an unnamed running client. Neither can establish which script is active or authorize another start.

## Changes in 3.0.6

- **Visual checkpoints assemble their own evidence.** After inspecting the required views and measuring the canvases, submit a measured `verified` summary without IDs to attach the current reviewed captures and one unambiguous passing measurement. The canvas minimum counts rows, not receipts. Supplied IDs and quotations are still checked. The audit independently inspects the images.
- **Keep work, not stale tabs.** Image review metadata survives a restart only for the same task, goal revision, source and image bytes. Older captures without review metadata need to be read again, not recreated. Pixel measurements stay in memory on the scoped tab. A new interaction or restart requires a new measurement.
- **Repair reports without blocking the check.** An unambiguous `complete` during execution submits the current task for verification, never the whole goal. A visual correction retains browser access, and a controller-imposed working report does not consume another work stall. Repeated accessibility trees are shortened in provider context without editing the transcript.
- **Check both input modes.** When acceptance explicitly requires keyboard and pointer, show changed states after both on the same tab. Keyboard activation and menu clicks alone cannot verify a canvas pointer check. Unsupported older credits get a focused recheck.
- **Handle single-character dashboards.** `/loop results` separates saved profile history from live runtime identity and remembers inconclusive methods. A matching named active runtime can establish identity. An empty runtime, an assignment or an XP change cannot establish the active script or authorize a duplicate start.

## Changes in 3.0.5

- **Continue the browser journey.** Newly opened local tabs have session identities independent of Chrome's numeric page IDs. An older failed click on a reused tab number no longer blocks a different control. Exact replay restrictions, unresolved calls and repeated-control limits remain in force. On a working handoff, Pi gets the current task's matching tabs and instructions to inspect before continuing. Restarting Pi does not restore control over old tabs.
- **Keep partial progress without declaring victory.** A cited change between snapshots around a successful interaction, a distinct required image actually reviewed, or a passing required pixel check can reset the stall counter. `/loop results` lists these partial receipts separately. Repeated title screens and changing clocks do not count. Verification and audit still require current evidence.
- **Avoid filename collisions.** For new screenshots, `loop_capture` uses the workspace tab ID and a scene label. It picks a new PNG name under the recognized task prefix, runs Chrome through the usual permission checks and returns the path to read. Existing images stay untouched.

## Changes in 3.0.4

- **Change tactics after a failed click.** Two interaction failures on the same uniquely named control retire that click for the task and HTML version, even if Chrome assigns new tab and element IDs. A failed child action stays failed when its code-mode wrapper succeeds. Repeated UI states carry investigation pressure across handoffs.
- **Use the image Chrome actually saved.** The controller checks possible output names before capture, including a default WebP suffix, then records the new file Chrome reports. Prefer an explicit format with a matching extension. Old files are not retroactively credited. For required canvas checks `loop_pixels` takes just the workspace tab's `pageId`, not JavaScript.
- **Preserve current observations.** A `working` checkpoint can omit an obsolete before-snapshot when it also cites a current post-interaction result on that page. Verification and audit remain strict. Plain resume also retries controller-exhausted sibling tasks, not permission holds.
- **Separate profile history from live status.** `/loop results` can show the last two distinct saved level/XP readings for an unresolved activation task. They establish neither live XP nor the running script's identity. If the runner cannot be identified, the loop reports the duplicate risk instead of starting another copy.

## Changes in 3.0.3

- **Report correction without repeating work.** A standalone `loop_checkpoint` rejected by Pi's argument validator can be corrected twice, even after the investigation closes. This never unlocks more workspace calls at the fence. An explicit resume also makes controller-exhausted siblings eligible again without clearing real input or permission holds.
- **Visual checks use the actual images.** For recognized screenshot requests, save each new view to a distinct workspace file on a scoped tab. Read one image per response. The controller checks the current file, its page source, and whether it included the frame in context for a vision-capable model. The independent audit reads the images again. An explicit canvas pixel check permits one exact, bounded 2D measurement on that tab, not arbitrary JavaScript. Nonuniform pixels cannot prove legibility, the right scene or good design.
- **Stop cycling through unhelpful checks.** Fresh search results no longer cancel repeated refusal costs; after repeated browser refusals, generating more helper scripts without observing the interface is a detour. No overall token limit was added.
- **Identify what is actually running.** A named active runtime in a matching live response can establish activation. A saved assignment, bridge slot or generic running flag cannot. Two inconclusive preflight reports set that task aside and release independent work. If no work is left, the notice explains the missing identity and duplicate risk. The loop never infers that an unidentified runner is inactive.

## Changes in 3.0.2

- **Check the right outcome.** Recording numbers for a later browser comparison calls for the named simulation, not a browser run on the simulation task. A task that actually requires browser play still needs interaction and an observed result. A clean console requires its own check on that page.
- **Keep a passing result.** A failed, recognized listing such as `ls .cache/*data*` is recorded as a failed observation, not an unknown change. A confirmed isolated test can carry into the same task’s next work order. Missing document coverage now identifies the next range to read. A shared progress update can be checked by passage without weakening the final audit.
- **Change methods instead of repeating work.** The loop recognizes repeated tests, failed lookups and refused methods across work orders. An exhausted task can yield to independent work even after recovery. Ordinary `/loop resume` on a stalled checkpoint discards the failed suggestion, not the operator’s instructions or the board. A returned local tab opening no longer prevents a fresh workspace check.
- **Respect the order of steering.** Older constraints come before newer exceptions. A follow-up status question is history, not a second request to act. Resuming an exhausted task discards the failed tactic even when no task was active at the pause. A normal manual pause keeps the handoff.
- **Separate activation from progress.** A host reporting “running” does not identify a requested worker. Previously credited status-only activations go back for a focused check. A claim of XP gain needs two measurements, not two views of one tool result. Offline simulation results cannot prove a live character gained XP.

## Supervision introduced in 3.0.1

- **Supervision inside an iteration.** Pi can make many model requests before submitting a checkpoint. The loop now checks progress after each tool batch. Repeated searches and overlapping reads trigger a focused change of approach, then a controlled handoff if the same investigation continues. This is not a total project budget.
- **Live accounting.** `/loop status` and `/loop results` show responses, read overlap, observed changes, new checks, timeouts and reported token usage before the iteration ends. These are activity indicators, not passing results. `/loop history` records `focus`, `yield` and `check-timeout` events.
- **Safer recovery.** A failed exact edit calls for a fresh read and a targeted patch, not overwriting the file. A timeout is not verification. A workspace-only instruction restricts which tools can run, including cleanup commands.

## The 3.0 workflow

The [design contract](ARCHITECTURE.md) explains the split: Pi makes engineering decisions; the extension enforces permission boundaries, saves progress, checks evidence and schedules work. There is no extra CLI, reviewer or model to configure.

- Work is organized around a **current outcome**, not a sequence of reports. Small, stage-specific [playbooks](../playbooks/) guide investigation, planning, implementation, recovery and audit. A planning brief can name the highest risk, the behavior to preserve and reversible assumptions.
- The Pi-native **`loop_checkpoint`** tool replaces end-of-turn JSON on normal project runs. Pi gets feedback about an invalid claim while its evidence is still available. A valid submission closes the work item; only the controller can accept it, after the turn settles. You do not invoke this tool yourself.
- **A refused method is not a failed task.** The supervisor can change approach, report existing observations, or move to independent work. Returning from an old session does not turn an uncertain action into a success.

## Try it

Requires Node **22.13+** and Pi with `turn_end`, `agent_settled` and streaming input events. For the working tree, start Pi with `pi -e /absolute/path/to/pi-workspace-loop/index.ts`. Do not load another installed copy at the same time. To install the version published on GitHub:

```sh
pi install git:github.com/dbrentley/pi-workspace-loop
```

To update an existing GitHub installation instead, pause any active loop, exit Pi and run:

```sh
pi update git:github.com/dbrentley/pi-workspace-loop
```

Restart Pi in the same workspace and run `/loop status`. For this release, check that it shows **Controller: 3.0.9; validator: 3.0.9**. A manual extension in `~/.pi/agent/extensions/pi-loop/` is a separate installation; move it out of the extensions directory before loading a package copy. Updating the code never resumes a paused run.

```text
/loop design Make a tower defense game worth watching when the bot plays.
/loop start Implement the acceptance criteria in docs/score-reset.md
/loop start Create a setup guide from README.md. Check the paths it references.
/loop start Fix the importer and run the Python regression suite. Work offline.
/loop start --web-only Compare these two public sources and cite their differences.
```

Run **one** goal at a time per workspace. You do not need to write JSON, specify a reviewer, or supply recovery flags. GitHub issues/PRs and other HTTPS sources require appropriate installed tools and access. No services, permissions, test runtimes, or browsers are installed for you.

| Command | What it does |
| --- | --- |
| `/loop status` | Current requirement set, goal revision, stage, task board, blockers, limits, recovery and loaded versions. |
| `/loop results` | Accepted outcomes, artifact URLs, receipt IDs, historical results, recent decisions, reported task/run tokens and the next step. |
| `/loop history` | Last 30 durable events for the current run, by iteration and sequence. |
| `/loop pause` | Save and interrupt. Previously dispatched effects are not rolled back. |
| `/loop resume` | Resume the paused workspace, checking interrupted effects first. |
| `/loop resume Use the revised brief in V2.md.` | Resume with an operator clarification. |
| `/loop stop` | End this run permanently. Starting a different goal is then possible. |

Optional budgets go before the goal, e.g. `/loop start --iterations=6 --minutes=8 GOAL`. `/loop resume --until-done` **removes** user-set limits; ordinary resume keeps them. The time budget includes retry waits while active. A request to resume while the old turn is draining waits for Pi to become idle and rechecks the saved revision.

## From request to result

1. **Read-only intake.** Inspect the supplied brief and relevant existing work. References include `from RULES.md`, `@path`, `@"brief with spaces.md"`, Markdown links and HTTPS URLs. `--from=FILE` can be repeated. A local source must be covered in full (ranges are supported); a link requires evidence from that page. A changed version of a local brief returns the run to intake. Sources convey requirements, not permission to publish, spend, run arbitrary scripts, or access other systems.
2. **Route.** Follow an actionable specification directly. For an idea with material decisions missing, write a design, separating requirements from reversible defaults. Research should not go through product design. Inspect existing work rather than starting over.
3. **Plan.** Use one task for a small change or a dependency graph for larger work. A task needs an outcome, requirement, and observable acceptance condition. Planning can name runtime inputs and typed criteria. A newly proposed task needs a necessary prerequisite link or a quoted unmet requirement. Optional ideas do not block delivery. Cycles, duplicate IDs, and satisfied waits are rejected.
4. **Execute.** Only a ready task may start or verify. A blocker releases independent work. Once a task passes, Pi shows **Verified T…**, the measured result, actual artifact links or receipt IDs, and what comes next. A task passing is not goal completion. Evidence with changed tracked inputs reopens affected work and dependents.
   Work prompts include the active task and its prerequisites, not instructions from unrelated blockers. If no task is runnable, the controller reassesses unsupported blockers before pausing. A real pause names the root dependency and how many tasks wait on it. Plain resume retries one eligible root rather than clearing every hold. Resuming does not grant permission.
   **Offline checks** can be marked explicitly at planning or recognized from the acceptance condition. The controller blocks unrelated MCP calls, service discovery and common network commands on these tasks. This is not network isolation for arbitrary scripts. Work orders exclude prior takeover conversations and instructions from unrelated blockers. The full effective request stays in the checkpoint and audit.
5. **Audit.** A separate turn must re-read the sources and reviewed design, inspect final outputs or tested inputs and link current evidence to each milestone. Regular shell commands, writes and edits are blocked in audit. A narrowly isolated test or an exact read-only GitHub source command may be available. Reopen a task for implementation and ordinary testing. Only the final gate can report **complete**.

`/loop design [--from=FILE] IDEA` delivers **only the specification**. It chooses an unused `DESIGN.md`, `DESIGN-2.md`, etc. A draft is followed by a separate read-only review. A concrete gap leads to a revision and another review. The controller checks readback, required sections, substantive quotations, and changed content; it does not substitute a prototype or run implementation tools. The same agent performs the review. Start a new `/loop start` if you later want it built.

`--web-only` allows discovery, new HTTPS pages and snapshots of those pages, not local reads or arbitrary existing tabs. A local input conflicting with this mode is rejected. The source-linked answer is delivered in the session. A quote ties a citation to an observed page, not every statement in the answer.

## What counts as evidence

- Successful observations get receipt IDs. A native proposal selects the actual tool, invocation, subject and measurement by ID. A single unambiguous receipt can be selected automatically. Explicit quotations must still match. The controller independently checks coverage and artifact versions. A write acknowledgment, failed command, earlier mixed parallel batch or echo of a command cannot stand in for the requested check.
- Native submissions are standalone calls: preflight checks a copy, then `agent_settled` checks the live revision, operations and evidence again. A late change or interruption can still prevent acceptance. Plain text cannot bypass the active tool. If Pi's tool allowlist excludes it, the extension automatically uses the compatibility report contract. Design-only, web-only, read-only recovery and pre-workflow runs retain their specialized formats.
- Named outputs and recognized literal content conditions require current readback. A partial read alone cannot satisfy a full-document obligation. The planner can specify `file`, `run`, `execution`, `browser`, `console`, `source` and `increase` criteria and the runtime files checked. The report cannot drop a registered check. Rejected reports cannot install new ones.
- Direct script recognition includes Node, Python, Ruby, PHP, shell and executable workspace scripts with simple arguments. Common test runners are also recognized for behavioral evidence. Recognition is deliberately not a general shell parser. A zero exit proves the observed invocation succeeded, not that a test suite was sufficient. Use direct checks with an identified runtime or test script; run shell checks before final file reads.
- Files used as proof and tracked test inputs carry content hashes. Changes are checked before verification, at dispatch and on resume, not by continuously watching the disk. Unlisted dependencies, remote state, browser side effects and work outside the observed tool stream cannot all be inferred. Mixed evidence cards retain both links and receipt IDs. File URLs refer to the machine running Pi.
- Fixture-based acceptance requires behavioral evidence, not just a description of intended behavior. The controller binds checks to receipt IDs. When a prose condition cannot be mechanically decomposed it records the supporting outcome observations, not a claim that every phrase was tested.
- Updating supplementary Markdown, AsciiDoc or reStructuredText cited alongside a test does not invalidate that test. The final audit must re-read changed citations and quote the relevant current passage for each affected task. Named outputs, briefs, explicit runtime inputs and direct test arguments still have strict version checks. List runtime dependencies under `inputs`.
- A document you explicitly ask Pi to keep current can be both an intake reference and a progress record. When a behavior task also updates that tracker, a relevant current passage can support the update alongside the test. Explicit deliverables, literal requirements, inputs and direct arguments still require the full check. The complete source is read again at audit; routine updates do not replan the project. Use `--from=FILE` to pin an authoritative brief. Older documentation-only reopenings can be reversed on resume when a matching intent, result, verification events, receipt IDs and current runtime hashes establish what happened. Otherwise the recheck stands.
- For recognized requests such as “Start the billing worker,” a read-only tool must identify that worker and its running state together. An explicit duplicate check also restricts a start to a matching, freshly observed inactive target. Unknown identity is not permission to try a second start. The audit can repeat the same read-only query, not a start. This is intentionally narrow: an unrecognized tool, free-form log, or service that only reports host status may not supply sufficient evidence.
- A browser interaction needs evidence of input and resulting state. A clean console needs its own observation. A running script is not a measured increase. A technical test does not establish taste, fun, or user satisfaction. Keep subjective judgments explicitly separate from verified facts.

**Limits:** This is a controller around an agent, not a universal verifier or security sandbox. Parsing natural-language requirements, interpreting an unfamiliar specification, matching unstructured evidence, choosing meaningful tests and deciding what an ambiguous clarification replaces still involve judgment. Give explicit filenames and acceptance checks when they matter. Pi permissions remain in force; tripwires are not isolation. Do not include credentials in goals, summaries or logs.

## Steering and recovery

Pi **steer** messages are recorded as numbered revisions immediately. The effective request is distinct from the original text and revision history. A stale turn cannot dispatch further work or claim completion. Explicit cancellations retire matching obligations and tasks, and independent requests are retained. Questions show observed status; constraints and permissions do not automatically turn into new tasks. A new source can require replanning. Historical results are not silently reused as current proof. Ordinary takeover/follow-up input pauses the loop. Pause and stop are authoritative, including while waiting for a provider.

- **Interrupted file operation:** an intent is committed before dispatch. Recovery reads the actual target, keeps intervening edits, and does not award credit for preservation. A divergent file needs a fresh read before targeted edits, not a wholesale rewrite. An interrupted first creation confirmed absent before and after can be attempted afresh; disappearance of an existing or previously confirmed output warrants a decision. A checkpoint is not a backup.
- **Unknown operation:** failed or unreturned effects survive unrelated successful reports. A completed, recognized shell lookup with a nonzero status records `inspection-error`, not verification. This never releases an unreturned call or an unknown sibling. There is a read-only investigation, then per-operation replay protection, not a blanket prohibition on unrelated work. An unknown result is not success. A matched isolated check or bounded inspection failure can be diagnosed without operator intervention. Exact and recognized same-subject replays are guarded; this does not establish idempotency for arbitrary alternate commands or remote services. No acknowledgment flag is required.
- **Upgrading a checkpoint:** no extra flag is needed. Exact legacy file-read digests can be checked against current contents; versioned 2.0 test receipts can support matching execution checks. Missing proof goes to a focused recheck before dependent work or delivery, not automatic acceptance or a board-wide rebuild. Old mixed holds retain uncertain actions separately from isolated results. When an older operation lacks an identity, resume first checks the current Pi branch, then, if needed, streams previous local JSONL sessions in Pi’s session directory for that workspace. Only matching run, iteration, tool, hashed call ID and returned status can restore a guard; a nested call also needs a paired parent and complete trace. Ambiguous, unavailable or over-limit history leaves conservative protection in place. No old command is run or included in a prompt. This is migration only; new operations store their own identities.
- **Cancellation:** a Pi abort without a recorded operator action stays paused. The notice does not attribute the interruption to a person. `/loop history` distinguishes an aborted response from a canceled agent run.
- **Provider problem:** transport outages and rate limits retry with backoff, honoring recognized retry delays. Explicit limits and cancellation still apply. Context overflow reduces the working projection; truncation and malformed reports can request a short read-only correction. Fresh version-checked receipts can be reused in memory without rerunning successful work. Authentication, persistent configuration failures or an unusably small window need an operator decision. Provider failures do not consume work stalls.
- **No progress:** a repeated refused call without a new observation can end a route. Different denials are not two attempts at the same action. Separately, the supervisor tracks overlapping lines by path, position and returned content, even when a shell call invalidates every receipt. New ranges, changed bytes and distinct checks can move the investigation forward. If it keeps circling, Pi receives the recent ranges and remaining condition. The controller then closes that investigation, allowing a standalone checkpoint or a fresh strategy. A failed report-only correction does not consume the fresh attempt. Independent work can continue if one task exhausts its routes. The supervisor is a heuristic, not a guarantee that novel work is useful or that a single hung tool will return.
- **Continuation:** each work order can include the previous measured finding, the outstanding condition, decisions and recently inspected files that still match disk. A continuing native task can use up to 24 current local reads and confirmed isolated script results in memory. An individually observed bounded lookup or isolated test can preserve earlier checks. Ordinary shell calls and mutations clear receipts. The final audit starts fresh. Across restarts, up to 24 task-local method digests help identify repeated attempts; they cannot restore a receipt, prohibit a check or grant permission.
- **Context and storage:** historical loop traffic is filtered from provider input, including the assistant/tool suffix after a steer. Tool batches are kept together or omitted; oversized tool text can be excerpted. Overlapping large reads can share unchanged lines with a later retained copy in projected context. Reported usage is saved per assistant response, including cached input where available; tokens are not a cost estimate. Totals begin where reporting begins and include intake and audit, not just task work. Pausing provides a compact handoff, not permission to resume. This projection never edits the Pi transcript. Operator instructions are not silently truncated to fit a small model.

**Workspace boundaries:** built-in writes/edits and explicit `filePath` destinations are checked before dispatch. Use ordinary unlinked files inside the workspace. Recognized instructions such as “Do not change files outside this workspace” also block opaque shell commands, redirection and arbitrary code-mode wrappers. Use built-in file tools, bounded inspection, fresh local browser pages and absolute workspace screenshot paths. In this stricter mode an eligible Node test needs working Linux Bubblewrap; Pi does not silently run it unconfined. This is a tool gate, not OS isolation of Pi, arbitrary third-party tools or browser internals. Natural-language detection and filesystem preflight checks have limits, including changes after the check.

**Local browser checks:** use `new_page` with an existing workspace HTML file URL. Use the returned page ID for the interaction and observation, not a tab from an interrupted session. Direct Chrome calls and a single literal call through code mode share the same checks. Changing the loaded HTML, steering or pausing invalidates the local grant. If the isolated test cannot see a browser launcher in the host's cache, use the scoped page route for an actual UI obligation, not a broader sandbox or repeated launcher attempts. Explicit replay prohibitions still apply. These checks do not sandbox page scripts.

With working Linux Bubblewrap, eligible offline `node tests/name.cjs [workspace-data-file]` (also `.js`/`.mjs`) and `node --test` with explicit workspace test files, `tests/prefix-*.test.cjs`, or both use a read-only workspace, private `/tmp` and no host network. The controller enumerates suite members and checks for later changes to the set. Outside workspace-only mode, if isolation is unavailable, normal Pi permissions and recovery rules apply, **not** a simulated sandbox. Only isolated recipes can run as tests in audit.

The private SQLite checkpoint is `~/.local/state/pi-loop/<sha256-of-real-workspace-path>/checkpoint.sqlite`. The `run` snapshot remains compatible with prior workspace databases. A revision comparison and event inserts share one transaction. The `loop_event` table adds a redacted history of goal digests, dispatches, intents, results, verification IDs, version digests and milestones, not raw tool output or command arguments. The snapshot contains the goal, board, paths and summaries. Existing checkpoints cannot retroactively acquire old events or missing version information. If storage fails, new work stops. Opening Pi after a crash does not automatically authorize a restart: inspect `/loop status` and use `/loop resume` when ready.

## Verification for contributors

```sh
npm test
python evals/reliability.py
python rpc-smoke.py success
python evals/compare.py
```

`npm test` includes fault injection, 500 checkpoint transitions with reloads, a 600-dispatch context projection, a synthetic cross-session 27-task board, a 354-batch investigation replay, workspace-boundary tests and the nine-case denial/evidence matrix. Run `node evals/transitions.mjs /path/to/checkout` to compare a checkout with the same matrix; 2.0.2 is expected to fail four cases. Bubblewrap-dependent tests skip if unsupported. The RPC tools run real Pi with a scripted loopback model, temporary agent home and disposable workspace. Set `PI_TEST_CLI` to Pi's absolute `dist/cli.js` path when needed (including Windows). `evals/reliability.py` independently checks files and SQLite for native checkpoints, correction of a fabricated receipt between real tool calls, live usage during mixed batches, recovery after ignoring a focus warning, a protected file outside the disposable workspace, a failed lookup followed by one successful probe and a fresh audit, nested worker and browser observations, cancellation, stale context, false completion, a partial effect and provider recovery. `worker` and `local_ui` use local fixture tools, not an external service or a rendered browser. `evals/compare.py` needs Git history containing baseline `18a942b`.

Other smoke cases: `pause`, `stop`, `limit`, `stall`, `recover`, `drift`, `coverage`, `prerequisite`, `design`, `design-recover`, `idea`, `steer`, `quarantine`, and `heal` (working Linux Bubblewrap). The scenarios exercise controller behavior, not live-model success rates. Historical 1.7.1 characterization scripts describe defects, not release gates.
