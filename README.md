# Pi Workspace Loop

Give Pi a goal once. It works on the actual deliverable, checks the result and reviews it in a separate turn. No tickets or project-management setup required.

```text
/loop start Finish the dashboard against SPEC.md. Keep existing features. Run tests/check.mjs.
/loop start Make a self-contained puzzle game. Pick sensible defaults and try it in the browser.
/loop design Design a puzzle game for a five-minute break.
```

Use one command at a time. **Design** decides what to build. **Plan** investigates how to build it in this repository. **Start** implements and reviews the result. These are alternatives, not required steps. Design and plan stop before implementation.

## Plan a sprint ticket before implementing it

Start Pi at the repository root. Use an accessible, credential-free HTTPS work item, a local brief, or a task description:

```text
/loop plan https://example.atlassian.net/browse/APP-123
/loop plan --from=TICKET.md
/loop plan Add pagination to the existing audit log without breaking saved filters.
```

The loop inspects repository files and the supplied requirements, writes the first free `PLAN.md`, `PLAN-2.md`, etc., and reviews it in a separate read-only turn. Expect an implementation brief, acceptance criteria, existing code and affected components, the proposed changes, material risks and concrete tests. It does not run builds or tests, edit application files, commit, or update a ticket. It needs an existing project file to inspect. The plan itself is a new workspace file and may contain confidential project details; review it before sharing or staging.

After reading the result, point a new run at the exact artifact. No extra goal text is necessary:

```text
/loop start --from=PLAN.md
/loop start DESIGN-3.md
```

A source-only start requests implementation, repository conventions, appropriate tests and independent review, without publishing or committing. `--from="docs/My brief.md"` works with spaces. Extra goal text still sets your own instructions. No file is implicitly selected. A plan is a snapshot, not a live link or inherited permission: to check a changed ticket as well, supply it explicitly, e.g. `/loop start --from=PLAN.md --from=https://example.atlassian.net/browse/APP-123`. A supplied URL selects linked intake. Use only approved providers and workspaces.

A rejected exact-text edit of the run’s own draft can recover after a full read confirms the pre-edit file hash. Pi must use a corrected targeted edit, not replay the rejected patch or replace the draft. Incomplete readback after a design edit triggers a read-only verification pass, not another rewrite. `/loop resume` returns older mistaken “GAP: none” revisions to independent review of the existing file. It does not approve the old verdict or enable research retroactively.

**Adaptive design and engineering.** No extra command, ticket, or report. Pi is guided to investigate decisions that affect the outcome, compare alternatives when useful, and challenge assumptions against a real user journey or failure case. In design, `loop_calc` supports local arithmetic, combinations and sampling without replacement, without scripts or file access. For example, `{"expressions":["sample 100 10 5000 0 2 5"]}` checks two marked items, paying 0, 2 or 5 by hit count, and estimates the standard error over 5,000 independent trials. Direct implementation can get a focused behavior-check follow-up if only static evidence exists; this does not grant permission to run anything. Independent review checks changed code, not just the documentation. Simple edits stay narrow.

**Design refinements.** With fresh `--research --from=DESIGN.md`, the loop can offer public pages from the same unchanged, previously reviewed design as leads. No inherited verification: fetch again and independently recheck citations. Within an uninterrupted independent review of unchanged documents, successful source rechecks survive turn boundaries. The next turn lists only outstanding fetches; the reviewer can reopen any cited page for details. Resume starts fresh source checks. It does not import search words from the file. Design verdicts bind to actual readback, not a required quote. An independent reviewer can finish a large review over multiple turns using its own unchanged reads, never the writer’s. Revision still requires a substantive change, followed by a fresh review.

**Progress is distinct from proof.** A controller yield after new measured work preserves the next step. Reading the same text with different limits, rotating tool IDs or repeating a check does not establish new progress. Repeated unproductive attempts can still pause. No new tool access, replay rights or acceptance credit are granted by continuation.

**Finish the requested scope.** Review checks the whole result again after a repair. Explicit unfinished decisions can send an apparently ready spec back for revision. Direct work and review also challenge admissions of deferral. Resolve required values, examples and checks now; keep optional enhancements and user exclusions separate. The reviewer is directed to numerical claims and has a bounded calculator, but the controller does not infer the semantics of an application’s tables or certify its mathematics. These checks are heuristics, not proof of completeness. Unavailable sources, missing authority and genuinely implementation-dependent checks remain distinct from work Pi can finish now.

**Optional public research for design** (offline by default):

```text
/loop design --research A web-based multi-card keno game with simulated credits.
/loop design --research --from=DESIGN.md Improve the multi-card keno layout.
```

Use a public idea only: search terms may be sent to the internet. Requires a trusted, directly exposed search MCP server with `mcp__search__search` and `mcp__search__fetch_content`, annotated read-only (DuckDuckGo-style `URL:` results). Pi searches and reads public HTTPS results, documents findings under `## Sources` and fetches cited pages again in review. Search snippets alone cannot pass. If the primary search is empty, the controller can suggest a public Bing results page for that same query through the same approved fetch tool. Mention `DuckDuckGo only` to disable that fallback. Listed paths may be abbreviated; Pi must open and verify actual sources. Discovery URLs and candidate links can survive a continuation; no search results page counts as a citation. Keep search listings out of `## Sources`. Clearly labelled discovery logs and failed-access notes for known candidates are excluded from evidence, not credited or required as citations. First discovery, first readable page and first saved draft reset prior research stalls once each. If the provider isn't available the run pauses rather than inventing citations. No additional permission to implement, use shell commands, or access other workspace files. The server must enforce public DNS and redirect safety. Don't use this flag for confidential requests.

Research can use quoted phrases and bounded named terms from inspected public pages alongside the original topic, and follow relevant same-origin documentation links. Repeated listings and weak topic coverage prompt a different approach. A saved draft with thin coverage can receive one targeted follow-up, not an endless source quota. `/loop results` lists inspected pages. These text signals cannot establish source quality: check actual findings and unresolved assumptions in the design. Ordinary coding uses local repository evidence and the existing authorized source workflow, not automatic web searches.

## Example: implement a sprint ticket

Start Pi in the project repository and replace `<TICKET_URL>` with the direct HTTPS link to the work item:

```text
/loop start <TICKET_URL>
```

For private boards, sign in first using the Chrome session Pi can access through Chrome DevTools. GitHub issues and pull requests can also be read through an authenticated `gh` CLI. Do not put credentials in the URL or prompt.

## Install or update

Requires Node 22.13+ and Pi with streaming input, `turn_end` and `agent_settled`. Install once:

```sh
pi install git:github.com/dbrentley/pi-workspace-loop
```

To update, pause any active run, exit Pi and run:

```sh
pi update git:github.com/dbrentley/pi-workspace-loop
```

Start a fresh Pi session in the original workspace. `/loop status` should show `Controller: 4.6.0; validator: 4.6.0`. Updating doesn't resume anything. Don't load two copies of the extension.

**Existing checkpoints keep their workflow.** `/loop resume` preserves the board, proof and unresolved effects of older runs. It does not convert unfinished work to success or silently drop requirements. A new workspace goal uses direct mode by default. `/loop stop` ends a run permanently; do not use it just to update.

## How direct mode works

- Pi reads referenced requirements, inspects existing work and chooses its own approach. For an idea, it can make reversible design choices. Supplied specifications and constraints take priority. Planning is optional.
- Pi works in ordinary turns. The loop keeps recent findings and tool observations automatically. Pi doesn't have to generate a board, submit progress JSON or copy receipt IDs.
- Large writes and edits keep their file path and actual tool result in a compact context projection. To replace a file it has already changed in the current work item, Pi must first read the current version in full. Targeted edits remain available.
- When Pi reports readiness, the controller checks observed evidence. A separate review gets the request and inspection targets, not the previous verdict. The workspace stays read-only. Reviewers can inspect recorded Chrome observations and, when necessary, recheck the same verified local HTML in a separate isolated tab. A concrete review gap goes back for correction. Only a supported review completes the goal.
- A failed attempt isn't completion. Repeated identical observations trigger a change of approach and eventually a pause, rather than a fixed number of turns for the goal. There is no default elapsed-time or iteration limit. Keep Pi running; this isn't a daemon.

For explicit file references use `/loop start --from=SPEC.md …`. Optional limits: `--iterations=N`, `--minutes=M`. `/loop start --board …` selects the [older planning and ticket workflow](docs/BOARD.md). URL-based intake and `--web-only` retain their scoped source and citation paths. Web-only work cannot inspect local files.

## What you get at completion

On direct completion, Pi appends a visible result to the conversation without another model turn. It pairs the implementation summary with the independent review, file links, iterations and reported token usage. If review led to repairs, a separate historical note can show the original work. Run `/loop results` for the checkpoint handoff with receipt IDs and rechecked links, even after restarting Pi. Older checkpoints can only show what they saved. A new `/loop start` replaces the current run; reference any project brief or progress file you want it to inspect.

### Returning to a project

Consecutive direct starts in the same workspace automatically carry a small navigation map in the private checkpoint. It points to unchanged implementation files, nearby functions and line numbers, local browser entry points, reference documents and test scripts observed in completed work. No project file or extra model turn is required. Changed files lose their hints. This is not a transcript or a list of outstanding requirements: previous goals, permissions, test verdicts and browser sessions do not carry over. Use `/loop resume` to continue the *same* paused goal.

`/loop results` distinguishes observed file changes from model commentary. It compares the file bytes around successful built-in writes and edits and reports creations, modifications, reversions and later drift. Nearby declarations are navigation aids, not a semantic diff. Shell commands, external editors and interrupted operations are not attributed as confirmed edits. A no-op can still require readback but is not a recorded change.

Links come from recorded observations, not filenames proposed in prose. Saved screenshots are labeled **Capture**, not treated as proof of a visual review. Changed or missing files lose their current links. `file:` links refer to the machine running Pi; use the relative paths over SSH. No extra report files are added to your project.

## While it runs

| Command | Purpose |
| --- | --- |
| `/loop status` | Current goal, phase, usage, next action and installed versions |
| `/loop results` | Findings, evidence locations and what remains |
| `/loop history` | Recent checkpoint events |
| `/loop pause` | Interrupt and save without undoing operations |
| `/loop resume` | Continue, inspecting interrupted effects first |
| `/loop resume Keep the old API compatible.` | Continue with a clarification |
| `/loop stop` | End this run |

Use Pi steering to change the request while it runs. Newer instructions override conflicts, not unrelated requirements. Ordinary takeover pauses the loop. A previous turn can't verify a revised goal. No recovery flags are required. `--until-done` on resume removes an explicitly chosen budget.

## Browser housekeeping

For local HTML, the model can use `loop_tabs` when Chrome exposes `new_page`, `list_pages` and `close_page`. It reuses the same current file and limits recognized opens to three concurrent reservations per active run. New managed tabs use separate isolated contexts, not your signed-in browser state. The model can release finished tabs during work; review asks for cleanup and direct mode reminds once if omitted.

`loop_tabs` uses Chrome MCP, not a second browser. `{pageId}` inspects a managed tab. `{pageId,uid}` clicks a unique current control and `{pageId,key}` presses a key. Both recheck ownership and return a fresh snapshot when possible. The agent must verify the resulting state; a successful click alone isn't a pass. For creative goals, explicitly separate the agent’s critique from verified behavior. Tests cannot certify enjoyment or replace requested human approval.

When a direct goal explicitly asks to remove the agent’s own temporary files, `loop_cleanup {}` lists eligible scratch files. `loop_cleanup {path}` removes one unchanged file created by the loop directly under `.loop-tmp/` or `.build/`. No recursive deletion, old untracked files, linked files or arbitrary shell cleanup. Preserve and disclose legacy leftovers that lack ownership records.

In direct review, `loop_tabs {"evidence":true}` shows bounded excerpts from the implementation’s observed UI sequence, not a new live test. These excerpts are in memory only. After restart the reviewer can still recheck an eligible, unchanged local document from current proof. Only a document with observed interaction can be exercised through managed review input. No general browser navigation, script evaluation, file output or server startup is granted. Chrome isolation separates browser state; it is not a network or OS sandbox.

Cleanup checks the live page ID, URL, isolated context and in-memory session. It won't close the last page, pages it cannot identify, or tabs inherited after restart. An interrupted, redirected, failed or unsupported browser operation can leave a tab behind; check Chrome if the loop reports retained tabs. Unmanaged opens consume capacity but aren't automatically closed. This is not a browser-wide limit on popups, subprocesses or other extensions.

## Safety and evidence

The controller journals operations before mutation, preserves uncertain actions without assuming success, and checks observed file versions and recognized commands. A saved profile, unnamed runner or rising XP isn't proof of a specific live script. Don't start a duplicate to resolve uncertain identity. Automated checks don't prove subjective qualities such as fun. The review uses a fresh turn of the configured model, not a second human or an independent model provider.

Workspace limits are preflight checks, not an OS sandbox. Tool behavior, filesystem races and arbitrary natural-language constraints have limits. Isolated Node checks require working Linux Bubblewrap. Use appropriate Pi permissions and a disposable workspace for untrusted code. No automatic deployment, publication or broad process cleanup.

The private workspace checkpoint is `~/.local/state/pi-loop/<sha256-of-real-workspace-path>/checkpoint.sqlite`. It contains the request, progress and evidence metadata. Keep credentials out of prompts and reports.

## Development

Load a checkout with `pi -e /absolute/path/to/pi-workspace-loop/index.ts`. Run `npm test` for unit and transition tests. `python -B evals/reliability.py` runs real Pi RPC with a scripted local model in temporary workspaces; set `PI_TEST_CLI` to Pi's `dist/cli.js` if needed. `rpc-smoke.py` exercises board compatibility and design. See [architecture](docs/ARCHITECTURE.md) for the execution contract and limitations.
