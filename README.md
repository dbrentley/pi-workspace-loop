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

`/loop status` prints the loaded controller version. After updating, check that version before resuming; if `/reload` still shows the old version, exit Pi and reopen the session in the same workspace. Successful inspecting tools now print receipt IDs. During a final audit, finish shell work first, then inspect the artifacts and cite current receipts; failed commands cannot verify a result.

Optional caps go before the goal: `/loop start --iterations=6 --minutes=8 GOAL`. Stop ends a run permanently. `/loop resume --until-done` explicitly removes limits on a paused run. Closing Pi stops execution; reopen the same workspace and resume explicitly. Inspect any partially completed action before retrying.

User clarifications persist across iterations. Pause and takeover request interruption and block subsequent tool calls from the draining run; they do not roll back actions already in flight. If a checkpoint fails to save, the loop stops scheduling; fix the storage problem and check `/loop status` in the same window before resuming. An inspection from before a potentially mutating tool call (or in the same mixed parallel batch) cannot verify the later state. Use a fresh read or a separate test command.

Completion requires an agent report with a check matching successful inspection output. This checks for evidence, not the correctness of the agent's judgment. Four consecutive attempts without fresh checkable evidence pause the loop. Tool permissions still apply; consequential-operation checks are tripwires, not a sandbox. Keep credentials out of prompts and summaries. Checkpoints are stored outside the project at `~/.local/state/pi-loop/<workspace-hash>/checkpoint.sqlite`.

## Tests

Run `npm test` for the core and controller regression tests. `python rpc-smoke.py success` exercises real Pi command dispatch and file tools against a deterministic localhost model; also available: `pause`, `stop`, `limit`, `stall`, `recover`. The fixture needs Pi on PATH; on Windows set `PI_TEST_CLI` to Pi's `dist/cli.js`. No paid provider required.
