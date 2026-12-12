# Pi Workspace Loop

Give Pi a goal once. `/loop` runs one step at a time, asks for verification, and checkpoints progress between iterations. There is no default time or iteration cutoff. Normal provider costs apply; this is not a daemon.

## Install

Requires Git, Pi 1.9.x, and Node 22.13+. No GitHub account, token, or SSH key is required. Install from your shell:

```sh
pi install git:github.com/dbrentley/pi-workspace-loop
```

Then run `/reload` and `/loop status` inside Pi. `No workspace loop.` means the command loaded and no goal has been started in that workspace.

**Existing manual install:** If migrating from the manually installed extension, **pause the loop**, move the old `~/.pi/agent/extensions/pi-loop/` outside the extensions directory, then install and `/reload`. Do not load both copies. The package reuses existing workspace checkpoints.

## Use in Pi

```text
/loop start Create a setup guide from the actual project files and verify the paths it references.
/loop status
/loop pause
/loop resume
/loop resume Use README.md as authoritative.
/loop stop
```

For internet-only research with the Chrome DevTools MCP tools configured, use `/loop start --web-only Research the game Adventure Land and cite sources`. This mode permits tool discovery, opening a new HTTPS page and taking a text snapshot of a page opened by this run; it does not permit reading local files or inspecting arbitrary existing tabs. The answer is delivered as prose with a source URL and a quote matched against a successful snapshot. This grounds a citation, not every assertion in the answer. No browser tools or permissions are installed by the extension. Outside that mode, discovery is also allowed during recovery, but it never counts as proof that a goal was met.

When a task passes its acceptance check, Pi prints **Verified T…**, a one-sentence result, evidence locations, and the next task. `/loop results` shows the verified milestones again after a reload. File URLs point to the workspace on the machine running Pi (for SSH sessions, open the path on the remote machine). Checks with no known artifact show receipt IDs instead of guessed links. The final audit produces a separate **complete** notice; a task passing does not finish the project.

When a run pauses, Pi shows a short operator notice: why it stopped, what you need to do, and the command to type. Acknowledging uncertain effects is conditional on your review; it is never the default just because a run paused. `/loop status` repeats that notice first and then shows the full debug details (goal, task board, agent next step, reason and receipts).

`/loop status` prints the loaded controller version. After updating, check that version before resuming; if `/reload` still shows the old version, exit Pi and reopen the session in the same workspace. Successful inspecting tools now print receipt IDs. During a final audit, finish shell work first, then inspect the artifacts and cite current receipts; failed commands cannot verify a result.

### One command, from idea or requirements to delivery (1.4)

```text
/loop start Implement the acceptance criteria in docs/score-reset.md
/loop start Implement https://github.com/OWNER/REPO/issues/42
/loop start Make a tower defense game that's fun to watch when the bot plays.
```

`start` first **inspects, without implementing**. It recognizes HTTPS links, Markdown links, `@path` inputs and common phrases like `from RULES.md`. Use `@"brief with spaces.md"` if a file reference is ambiguous. For linked pages it needs an available browser, or for GitHub issue/PR bodies, an authorized `gh` installation. A linked source needs a successful inspection and a grounded requirements summary; pasting a URL is not proof it was read. Linked assets, attachments and comments are not recursively imported.

- **Well-defined request:** follow the supplied behavior. Skip design and make a task board; a small fix can be one task planned during intake.
- **Vague product idea:** draft a non-overwriting `DESIGN.md`, review it in a separate read-only iteration, resolve gaps, then plan from the reviewed spec. Research goals do not need product specs.
- **Execute:** `/loop status` shows the routing reason, tasks, requirements, acceptance conditions, dependencies and blockers. Only a ready task can start. The board lives in the checkpoint, not in your repository. Tasks can add prerequisites; invalid or cyclic dependency graphs are rejected. A blocked task does not stop independent work.
- **Audit:** after all tasks have inspection evidence, a separate iteration checks the original request and rereads the linked inputs and generated spec. If it finds a regression it can reopen a task and its dependents, or add missing work. Existing checkpointed runs keep their old workflow; the new default applies to new starts.

Routing, requirement interpretation and the quality of an acceptance check are agent judgments. The controller verifies the phase order, dependency graph and receipts; it does not prove that a product is enjoyable or that a ticket was interpreted perfectly. Review matters especially for vague ideas. `/loop pause` and `/loop resume <clarification>` still work.

### Design an idea without building it

```text
/loop design Make a tower defense game that's fun to watch the bot play.
```

Run this in the intended workspace. The **deliverable is the spec**, not code. Pi drafts `DESIGN.md`, then uses a separate, **read-only review iteration** to challenge it as if it were the implementer. A build-ready draft can pass at that point. Otherwise the reviewer identifies a concrete gap and quotes the relevant passage. The next iteration revises that gap; another read-only iteration decides whether it is actually resolved. A write acknowledgment, a stale read, a repeated revision, or simply adding more pages is not the completion gate.

The spec separates requirements from assumptions, describes behavior, gives acceptance criteria for the *future implementation*, and states what's out of scope. Design review does not pretend the future product has been tested. The same agent does the review; whether the spec captures your intent is still a judgment, not a deterministic proof.

To supply authoritative inputs, use `/loop design --from=GAME_SPEC.md Adapt this idea for two players`, or say `Follow GAME_SPEC.md ...` in the idea. Repeat `--from` or quote a filename with spaces. The controller requires fresh reads of the named sources during review. Existing output names are skipped (`DESIGN-2.md`, etc.); the model may read the named inputs and output, but may only edit its own spec. Shells, implementation files, browser actions and publishing tools are not available to design iterations. These are Pi tool gates, not an OS sandbox.

`/loop status` shows the artifact, stage and latest gap. Pause, resume, clarification, optional budget flags, and crash checkpoints work like a normal loop. Nothing starts building automatically. After you approve the result, start a **new** goal, for example `/loop start Build the game described in DESIGN.md` (use the actual filename from status).

### Completion, blockers and recovery (1.2)

- **Durable requirements.** Try `/loop start Verify GUIDE and that helper.mjs succeeds`. Status shows `read GUIDE` and `run helper.mjs` separately. A read cannot stand in for running the script. The controller recognizes a narrow set of explicit file instructions; the agent can also propose additive `{kind, path}` requirements. A later report cannot delete them. Reads and successful direct script invocations (`node`, `python`, `python3`, `sh`, `bash`, or `./script`; simple `&&` chains) supply subject-specific evidence. Existing quotes still matter. A zero exit code proves a successful invocation, not correct application behavior. UI appearance, API semantics and broad specifications still require appropriate behavioral checks; there is no universal intent parser.
- **Freshness.** A known edit invalidates that path's read proof and execution proofs. An opaque command, including a shell verification invocation, conservatively invalidates previous coverage. Run execution checks first, then read the final artifacts. Independent requirements need not be re-planned. Resume revalidates coverage because a user may have changed files. Paths are compared by normalized workspace pathname, not by resolving every possible alias or monitoring all external writers.
- **Missing inputs.** An ordinary unsupported claim that a named local file is missing gets one read-only inspection turn. A matching failed read can establish absence; an unresolved claim is labeled unconfirmed. Permission, sensitive-input and policy stops are not invitations to try harder. No command is run automatically to satisfy a check.
- **Interrupted changes.** Known `edit`/`write` targets are journaled before dispatch. On resume, read the affected file, not an unrelated README. A matching full read can reconcile a known post-image; an identical reconciled write/edit cannot be replayed. For ordinary workspace files, `/loop resume` keeps existing text when it differs or there is no expected post-edit image (see below). An interrupted shell command does not require operator acknowledgment. Plain resume inspects pending files and sets unclassified actions aside without replaying them or awarding credit. Old checkpoints without target information retain the earlier conservative inspection fallback.

Optional caps go before the goal: `/loop start --iterations=6 --minutes=8 GOAL`. Stop ends a run permanently. `/loop resume --until-done` explicitly removes limits on a paused run. Closing Pi stops execution; reopen the same workspace and resume explicitly. Inspect any partially completed action before retrying.

Mid-run text sent with Pi's **steer** behavior immediately commits a numbered goal revision. The newest operator instruction overrides conflicting older instructions; everything else still applies. During execution or audit it becomes the priority task without discarding verified milestones. The old turn cannot dispatch more tools or complete the superseded task; calls already dispatched are not undone. `/loop status` shows the effective goal. A steer is not a blanket bypass of tool permissions, design-only mode or unknown external effects. A historical recovery hold whose journal consists entirely of successful isolated checks is archived automatically on resume or steering, not carried as a permanent offline restriction. Ordinary takeover and follow-up input still pause it. Pausing does not put all historical loop prompts and tool outputs back into the next model request: Pi keeps the transcript on disk, sends a compact checkpoint handoff, and preserves ordinary conversation including the new request. This addresses takeover overflow, not arbitrary oversized files or long non-loop conversations. If you explicitly resume a paused run while the previous turn is draining, the command waits for idle and checks that it is still the same paused checkpoint.

User clarifications persist across iterations. Pause and takeover request interruption and block subsequent tool calls from the draining run; they do not roll back actions already in flight. If a checkpoint fails to save, the loop stops scheduling; fix the storage problem and check `/loop status` in the same window before resuming. An inspection from before a potentially mutating tool call (or in the same mixed parallel batch) cannot verify the later state. Use a fresh read or a separate test command.

Completion requires an agent report with a check matching successful inspection output. This checks for evidence, not the correctness of the agent's judgment. Four consecutive attempts without fresh checkable evidence pause the loop. Tool permissions still apply; consequential-operation checks are tripwires, not a sandbox. Keep credentials out of prompts and summaries. Checkpoints are stored outside the project at `~/.local/state/pi-loop/<workspace-hash>/checkpoint.sqlite`.

### Automatic recovery for offline verification (1.6)

A routine verification error need not become an operator decision. If an offline turn settled normally but its report failed validation, the controller checks the actual session branch against the journal. Supported failures include simple inspection-only shell commands, code-mode calls that never dispatched, and complete traces of a narrow set of local HTML game probes (observed page IDs, DOM reads, known game controls). It keeps existing files, returns to the current task, and asks the agent to inspect evidence before trying anything else. Recovery alone never verifies a task. Unknown scripts, external tabs, missing results, unsupported effects and actual crashes are not automatically acknowledged.

On Linux with working Bubblewrap, direct `node tests/name.cjs [workspace-data-file]` (also `.js`/`.mjs`) checks for offline goals run in a separate namespace with read-only workspace, private `/tmp`, and no host network. A failed assertion there can be diagnosed and repaired without pausing for reconciliation. No package is installed automatically. Tests needing writes to the project or external services are not supported by this isolated recipe. Where isolation is unavailable the ordinary permission/recovery rules still apply. Already-paused sessions require explicit `/loop resume`, but no special flag or suggested-next-step text for recognized cases. Repeated failures without progress still pause.

### What does “reconcile” mean?

It means **decide which copy on disk to keep after an uncertain action**. It does not mean reset the project, rerun the command, or approve a test. A malformed checkpoint also does not mean no work was done. If all observed mutation calls finished successfully and only the execution report failed, Pi can take a read-only report-repair turn. A crash, failed tool or mismatched file still needs recovery.

1. Normally just use **`/loop resume`**. For journaled writes/edits to existing workspace text in ordinary runs, Pi inspects the named paths. A match prevents replay; otherwise it keeps the current file as the baseline. If only the first page fit, it does **not** claim to have verified the full file. A preserve-only recovery turn cannot finish the goal. Subsequent built-in edits to a kept file need a fresh read of the passages; wholesale `write` is blocked. As elsewhere, these are tool gates, not a shell sandbox.
2. A normal run with an unknown action now gets a dedicated read-only investigation. The prompt names pending paths and asks for built-in `read`, `ls`, `find`, or `grep`; trying shell during this investigation is refused without aborting the turn. New checkpoints record tool name, iteration, call identifier digest and whether a result returned, without storing shell commands or arguments. Keeping known files does not clear the unknown action. Once pending files have been inspected, the controller saves the unresolved journal and continues automatically in a restricted mode for the rest of the run. Local inspections, targeted edits after a read, creation after a confirmed missing-file read, and isolated Node tests are allowed. For a regression group use `node --test tests/prefix-*.test.cjs`; the controller enumerates the matching files itself and runs them in the read-only sandbox. For offline game goals, a fresh workspace HTML tab supports snapshots, input and console checks; old tabs and arbitrary browser scripts are not authorized. General shell and external services remain blocked. Recovery suggests existing test logs and provides literal text to cite without treating screenshot descriptions as console evidence. An unknown action is never counted as verified. Missing files and design-only ownership checks remain conservative. A real missing input or unavailable capability can still block the task; the checkpoint is not a backup.
3. If you still see the old combined message (“does not match ... or has no verifiable ...”), check the controller version. Reload or restart Pi **in the same workspace**. Updating the extension does not certify earlier edits or resume the loop.

## Tests

Run `npm test` for the core and controller regression tests. `python rpc-smoke.py success` exercises real Pi command dispatch and file tools against a deterministic localhost model; also available: `pause`, `stop`, `limit`, `stall`, `recover`, `drift`, `coverage`, `prerequisite`, `design`, `design-recover`, `idea`, `steer`, `heal` (Linux with working Bubblewrap). Run `python evals/compare.py` in a full Git checkout for paired, scripted comparisons against 1.1.0 with independent artifact checks (requires baseline commit `18a942b`). These are controller tests, not estimates of real-model reliability. The fixture needs Pi on PATH; on Windows set `PI_TEST_CLI` to Pi's `dist/cli.js`. No paid provider required.
