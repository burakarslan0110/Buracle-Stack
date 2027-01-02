# Changelog

Buracle Stack follows [semantic versioning](https://semver.org). CI publishes every release on `main` with a tag
`v<version>` and the install script attached; the GitHub release notes list each change.

## 1.4.0

### Added

- `buracle mem dream` links the memories that state the same fact in other words. The model only names them and quotes
  them; the code checks every pair, and no memory is changed. `--dry-run` shows the links first, `--undo RUN` takes them
  back.
- A session end runs such a dream by itself once its own work is done: one model call, at most one an hour on the machine
  and one a day for each brain, and never while another session waits for its capture. `memory.dream: false` turns it
  off, and `buracle mem status` shows the last one.
- A small local model (potion-base-8M, MIT, about 30 MB) helps a dream find memories that are alike in meaning but share few
  words. `buracle install` downloads it once, pinned by commit and sha256, unless `memory.dream` is off. Only the process
  that dreams loads it, and nothing depends on it.
- A search shows linked memories as one row with their number and the sessions behind them. `memory_get` with the id of
  the link lists them, and the Console shows them under "Says the same".
- `memory.runners.harness` picks the harness that runs the memory's model calls, also under Settings in the Console. With
  one named there, no other harness's CLI is called: sessions wait for it while it has no room. `auto` stays the default.

### Changed

- The `buracle` menu shows the key of every choice, opens on Update while updates wait, and goes around at both ends of
  the list. Each description fits a 40-column terminal. Without color it writes plain ASCII only.
- The logo is always there: in a low or narrow window its icon stands over or beside the choices, where one line of text
  stood before. Install, Update, Health check and Memory start with the same logo at the same place. Without color
  (`NO_COLOR`) the header stays one line of plain text.
- The line under the logo tells how many updates wait and when the last check ran. Before, it said "All good" without a
  check, and also when a check had failed.

### Fixed

- Sessions that end at the same moment no longer lose a memory: when CortexDB exits because several processes open the
  brain at once, it is started again. Before, about one write in ten failed in that case.
- What the capture at the end of a session learned is no longer lost when the brain cannot be written at that moment: the
  next try writes what is missing, without another model call. Sessions that end together see each other's new memories.
- The same `/remember` text is kept once, and a short one keeps its spaces to the letter.
- A memory that differs from an older one in a number, a name, a negation or a condition is stored as a memory of its own.
  Before, the capture at the end of a session could drop it or file it under the older claim, and `memory_write` refused
  it as a duplicate.
- A memory that several sessions learned names each of them as a source. Before, only the first one was named.
- A harness CLI in a memory call is ended with every process it started, whether it hangs or finishes. Ctrl-C ends the
  whole call and tries no other harness.
- A memory lock is no longer taken from a process that only stood still, for example while the computer slept. A restore
  that stood still keeps the brain closed until it is done.
- While `config.yaml` has an error that hides which harness may run the memory's model, no model is called. Before, the
  defaults applied, and another provider could get the session.
- Restoring one project over a brain with many newer memories no longer reads the whole brain once for each of them.
- Text pasted into the menu no longer runs a choice by its letters, in every terminal with bracketed paste.
- The menu keeps its new size after the terminal is resized. Before, the next key drew it at the old size.

## 1.3.0

### Added

- The toolchain installs [Playwright CLI](https://github.com/microsoft/playwright-cli) (`playwright-cli`), and the agents
  use it beside `chrome-devtools` for user flows, parallel browser sessions, Firefox and WebKit. It uses the Chrome you
  have. The guards check the files it writes.
- `buracle plan pause --for background --reason "<what>"` records a wait for CI, a deploy, a long build, a download or
  other work outside the turn. It asks nothing and approves nothing, and the plan goes on when the session wakes. Where
  nothing wakes the session (Codex and Pi without an orchestrator) it is refused, and the agent waits in the foreground.
- `buracle plan full-check` records the tree the full checks proved (before: `buracle plan budget --full-check`).

### Removed

- The 12 domain skills (`backend-engineering`, `testing-quality`, `security-engineering` and the others), the routing
  that named them on prompts and edits, and the setting `skills.autoload`. The workflows no longer load them either. An
  install removes the copies it made. A `skills.autoload` line in your `config.yaml` is ignored with a warning.
- Run sizes and budgets: `plan.size`, the `size:` line of a plan, `buracle plan set size`, `buracle plan budget`,
  `buracle flow budget`, the yes for `large` and every limit on hours, tasks, waves, checks, reviews and rounds. A run
  ends on evidence: the agent asks when the same failure comes back with nothing new learned. An old plan with `size:`
  goes on.
- Tool routing: the denial of built-in web search and page fetch, the tool reminders, the MCP lines added to prompts,
  and the settings `routing.strictness` and `routing.reminders`. Codex's own web search is no longer turned off.
  `buracle install` takes `plan.size` and `routing` out of your `config.yaml`.

### Changed

- A session whose prompt holds a whole lane brief is a lane worker, under any orchestrator or none: it cannot change the
  lead's plan state and its turn is never held. Before, only `BURACLE_ORCHESTRATED=worker` said so, which most
  orchestrators cannot set for one worker. A role set in the environment still wins.
- The first install asks in a terminal whether the agents may work without approval prompts (`permissions.bypass`).
- The agent chooses its tools. The tooling rule is a short list of what works well, and the workflows suggest a tool with
  the reason. The agent writes a memory only when you ask or when an important decision would be lost.
- On Codex, OpenCode and Pi, a path rule arrives as a note with the first edit of a matching file. Before, that edit was
  denied once.
- npm and PyPI releases are used 3 days after they are out (`update.minReleaseAgeDays`, was 0).

### Fixed

- The install failed for root on Linux ("nothing was installed"): the build took the `/root` in the guards' own patterns
  for a leaked home path.
- `buracle mem ui --serve` that starts after `~/.buracle` was removed (an uninstall while a session was starting) no longer
  brings the folder back and keeps running there for 30 minutes.
- Memory of a session that goes on after a pause: new work gets its own capture tries after an earlier capture was given
  up, a prompt sent during the model call keeps the session marked as active, and the same evidence is added to a memory
  once instead of after every pause.
- A skill that is no longer shipped leaves no empty folder in `~/.agents/skills`.

## 1.2.0

### Added

- `/bugfix` has a budget: 2 active hours, 1 review, 1 fix round and 2 long runs. At a limit the agent finishes the step
  in progress and hands back with the open points. `buracle flow budget` shows the use, and `--grant` records one more
  round you agreed to. Every fix still gets its independent review.
- The agent hears in the middle of a turn that a budget is spent, at its next tool call and again every 30 minutes.
  Before, only the end of a turn said so.
- Buracle Stack recognizes a session that t3code started (`T3CODE_THREAD_ID`: Claude Code, Pi, ACP agents and its
  terminals), so a lead that waits for its workers may end its turn there. For Codex and OpenCode in t3code, set
  `BURACLE_ORCHESTRATED=1` in the provider's environment variables.
- `buracle plan pause --for workers` records a wait for lanes or workers, and `buracle plan review start --also` records
  a second reviewer beside a running one.

### Changed

- The active hours of a run are halved: `standard` 3 (was 6), `large` 6 (was 12).
- Only you choose the size `large`. `buracle plan set size large` and `buracle config set plan.size large` wait for your
  yes when the agent runs them. A plan that says `size: large` without that yes counts as `standard`. This includes a
  run that was `large` before the update.
- Active time leaves out only the time the run waits for you. The time it waits for workers and long commands counts.
- The guide lists every environment variable you can set (Commands page).
- The descriptions of the skills the agent loads by itself are shorter, so a harness cuts fewer of them from its list.
- Minimum versions: Codex CLI 0.173.0 (was 0.154.0) and AGY CLI 1.5.22 (was 1.5.9).
- AGY CLI reads the skills from `~/.agents/skills` like every other harness, so `buracle skills add` reaches it too. The
  install removes the links it made in `~/.gemini/config/skills`.
- Qwen Code gets the always-on rules as a file in `~/.qwen/rules/buracle` in place of a block in `QWEN.md`, which its 1.0
  line does not read.
- The skills and the messages about project rules and skills speak of all seven harnesses. Some named only four.
- The workflow skills run a long measurement in full once before the change and once on the final code, with a small
  sample in between. They count every reviewer, also one in a worker, in another terminal or on another model.

### Fixed

- The time a run waited for your approval or answer after its turn ended counted as active time.
- A wait for workers was left out of the active time when the agent had recorded a pause, and counted when it had not.
- A message from Orca or t3code that wakes a session counted as a message from the user, so it could answer an open
  question or a consent request.
- Qwen Code 1.0 (`1.0.0-preview.2`) names its tools as Claude Code does, and no guard, routing rule or file check knew
  the new names: a `git push` ran without your yes. Every harness's guards now also read a tool they do not know by its
  arguments, so a renamed shell or edit tool stays guarded.
- Oh My Pi 19.5 and later edit files in a new format the write guard could not read, so an `edit` reached a protected file
  such as `.env`. The guard reads the current formats and refuses an edit whose files it cannot tell.
- AGY CLI renamed its tools (`write_file`, `edit_file`, `call_mcp_tool`), and the write guard, the file checks and the MCP
  tracking no longer saw them. A subagent's turn also counted as a session of yours.
- Codex: a guard hook that cannot start or runs out of time now refuses the call. Codex can ask you once more to trust
  the hook when `permissions.bypass` is off.
- OpenCode: with several folders open, the plugin answered for every session once per folder. Each session was captured
  and read that many times, the stop guard could run in the wrong folder, and a machine could run out of processes.
- Pi: the MCP servers the rules name were not on the model's tool list. A note on a call from a codemode script took the
  call's result away from the script. The plan state did not reach a run that went on after a compaction.
- Oh My Pi: a question in the new form format got no reminder to pause the run.
- Qwen Code: a `buracle` command in the agent's shell found no session, so no plan was bound and the stop guard, the
  pauses and the approvals did nothing there.
- Qwen Code: its own automatic memory stayed on beside the shared one. The install now turns it off, unless you set it.
- Qwen Code 0.x: the memory's model call used flags only 1.x knows, so it always failed. The hook timeouts were read as
  hours by 1.0.
- The shell guard refused a text search (`rg`, `grep`) whose pattern was the address of the Console's settings API.
- "Continue" did not end a pause that waited for workers, and "stop" did not replace it.
- A second reviewer of the same role replaced the first one's record.
- A subagent or a worker could grant the run another round with `buracle plan budget --grant`.

## 1.1.1

### Changed

- Buracle Stack no longer asks at a session start whether to share a skill you added to one harness by hand.
  `skills.share` now defaults to `off`, and you start sharing yourself with the new `/share-skill` command (Codex:
  `$share-skill`, Pi: `/skill:share-skill`), which every harness has. It lists the skills that wait, shows where each
  would go and its audit, and shares only what you say yes to. `buracle config set skills.share ask` brings the session
  question back. `buracle doctor` names the command when skills wait.

### Fixed

- `buracle update` kept showing one update waiting for a skill installed with `buracle skills add`, and never applied
  it. The skill's own Python scripts had written `__pycache__` files into its folder, so the copy looked edited by
  hand and was kept. A `.DS_Store` file and compiled Python in `__pycache__` no longer count as a local edit, and
  `skills add` no longer installs such a file from a source. A change to a file of the skill still needs `--force`.
- In skill sharing the same files asked about a declined skill again, and forced a link where a copy was possible.

## 1.1.0

### Added

- 12 domain skills: `backend-engineering`, `cloud-infrastructure`, `data-engineering`, `devops-delivery`,
  `frontend-engineering`, `llmops`, `mlops`, `observability-reliability`, `performance-engineering`,
  `security-engineering`, `system-architecture` and `testing-quality`. The agent loads them; you do not start them. The
  routing note names the fitting one once per session, when the prompt names its topic, when the agent edits a file of
  that work or when new code imports one of its packages. The workflows and review agents name them at their own steps.
  `buracle config set skills.autoload false` turns the routing note off.
- Skill sharing. When you add a skill to one harness by hand, the next session start notices it, and the agent asks
  you once whether to share it with the harnesses that lack it. `buracle skills scan` lists such skills, and
  `buracle skills share <id> [--to <harness>,…] [--dry-run] [--force]` lints and audits the skill, copies it into
  `~/.agents/skills` and links it from Claude Code's and AGY CLI's skill folders. `--no` stops the question until the
  skill changes, `buracle skills remove <id>` takes a share back, and `skills.share: off` turns the question off. The
  doctor's whole-machine report has a skill sharing line.
- Run size and budget for plan-build and goal-build. A plan has a run size, `small`, `standard` or `large`
  (`buracle plan set size <size>`, default `plan.size`), which caps active hours, tasks, waves, full-check runs, review
  launches, fix rounds and judge rounds. `buracle plan budget [--full-check] [--grant]` shows the use, counts a run of
  the full checks with the tree it proved, and records your grant of one more round. `buracle plan status` shows the
  `Budget:`, `Phases:` and `Tree:` lines, and `buracle plan validate` warns when a plan has more tasks or waves than its
  size allows.
- Orchestrators and several terminals. `BURACLE_ORCHESTRATED=worker` or `lead` marks a session for any orchestrator;
  Orca and herdr panes are still seen by their own variables. A worker is never held at the end of its turn, cannot
  change the lead's plan state, and sends its questions and consent requests to its coordinator. A coordinator whose
  last message says it waits for its workers, lanes or agents (in English or Turkish) may end its turn.
- `buracle lanes brief <plan>` writes one self-contained brief per independent lane of a plan or goal-build contract,
  into `<git common dir>/buracle/lanes/<slug>/`, for workers in an orchestrator or in other terminals.
- `buracle worktree detect`, `buracle worktree branch` and `buracle review-scope` work in a worktree that an
  orchestrator or `git worktree add` made. They read the base from the branch's history and switch nothing.
- The memory captures a session 10 minutes after its last turn as well as at its end, on every harness. A turn end arms
  one waiting `buracle mem finalize` per session, so a closed terminal or a host with no session-end event is captured
  too.
- `buracle mem status` shows the last capture, the last try that missed and why, how many sessions of the project wait
  and how many expired. `buracle mem doctor` lists the waiting sessions with the reason of the last try and the model
  runners that wait. `buracle mem capture --pending --limit 50` takes the waiting ones.
- `memory.runners.withTools` (default `false`). AGY CLI cannot turn its tools off in headless mode, so it takes the
  memory's model call only with this setting on: read-only, sandboxed, in plan mode and as the last choice.
- AGY CLI sessions are distilled from their prompts and the last answer in their transcript, because AGY's hooks get no
  assistant text.

### Changed

- plan-build and goal-build runs are shorter. A task runs its own `Verify:` and the tests it affects. The full checks
  run once per wave and once on the final tree, and a recorded result stands until a file it covers changes. The plan
  gets one review and the changes one review, plus a scoped review only for a fix that added a code path. Each task names
  its `New test:` behavior or `none` with the reason.
- plan-build fix rounds and goal-build judge rounds are capped by the run size (goal-build: 2, 3 or 4 rounds, was always
  4). At the cap the agent hands back with the open gaps instead of starting another round. The workflow band shows the
  round cap of the run.
- A session that already runs in a worktree something else made counts as isolated: the workflows ask no isolation
  question and create no worktree.
- A capture that keeps failing is given up after 8 held-back tries, and the session memory stays. It was retried until
  the session was 14 days old.
- Model runner failures are told apart. A signed-out CLI passes the call to the next harness at once and waits 6 hours,
  and the session spends no try. A CLI that refuses for good waits 7 days, and any other failure 30 minutes. One deadline
  covers the whole call, and a failed CLI is logged by its error lines only, capped and masked.
- In a session marked `BURACLE_ORCHESTRATED=worker`, the Claude Code mod opens no consent dialog, and Oh My Pi's eval
  cells keep the lane guard.
- New host limit `agy.no-stop-message`: AGY CLI's Stop payload has no last message, so a coordinator there pauses with
  `buracle plan pause --kind manual` while its workers run.
- The Codex host-limit probe for `codex.commands-without-turn` is checked again on Codex 0.177.3, whose plugin
  manifest has no `version` field in the binary's field run. Commands still become skills there.
- The guide's Workflows, Use cases, Memory, Commands, Harnesses, Tools and Guards pages describe these changes, in
  English and Turkish.

### Fixed

- Codex and AGY CLI sessions were rarely captured at their end: AGY has no session-end event, and a closed terminal
  sends none on any host. They waited for the 3-hour pending scan. The quiet capture now takes them.
- AGY CLI never took the memory's model call, because its print mode needed the prompt as an argument. It now reads the
  prompt on stdin, behind `memory.runners.withTools`.
- The English check of distilled memories dropped a memory for any non-English letter, even in a name, a quote or a
  path. It now counts the prose words only.
- `buracle doctor` checked the memory of your home folder. It now checks the project in the folder where it runs.
- The code index wrote `.git/info/exclude` without the repository lock that `buracle worktree create` holds, so one could
  drop the other's lines. The write now takes the lock.
- `buracle review-scope`, run inside another worktree, diffed the worktree of the session's plan instead of the one it
  runs in.

## 1.0.3

### Fixed

- The version is raised to 1.0.3, so the version in the menu banner and `buracle --version` matches the latest GitHub
  release again.
- `buracle install` reports the Homebrew tools that have a newer release, the same way the menu does. It runs the tools
  check of `buracle update`, names the tools in its result ("5 tool updates available: … — run `buracle update tools`")
  and refreshes the updates cache, so the menu's "updates waiting" count and the install agree. A failed check is
  logged and never fails the install.
- AGY CLI: every tool call was denied ("tool call denied by pre-tool hook: "), because AGY 1.5.21 requires a
  `decision` in the PreToolUse answer and Buracle Stack answered `{}`. A shell command the guards let through is now
  answered `ask`, so AGY's own command approval still decides (`-p` runs and `--dangerously-skip-permissions`, as Orca
  starts AGY, run it without a prompt); other calls are answered `allow`, the end of a turn `stop`, and a hook that
  fails open answers in the same shape.
- Claude Code: Buracle Stack's status line shows under another tool's `statusLine` command (such as Orca's), drawn by
  the plugin's mod. The subagent rows are drawn by the mod too, so the plugin no longer sets the deprecated
  `subagentStatusLine`. Synchronous hooks get at least 10 seconds, so a cold start no longer times them out.
- Under an orchestrator (Orca, herdr) or a host continuation, the routing check no longer holds the end of a turn
  open. The consent message also tells a worker to ask the coordinator that gave it the task.
- A hook that cannot read the project folder (macOS privacy controls) fails open and logs one clear line.
- `buracle doctor` looks for the omp workflow skills in `~/.agents/skills`, where the install puts them and omp reads
  them.
- Code index: a locked codegraph database on the first build counts as skipped, not failed. The MCP server starts only
  after Buracle Stack's own index run is done. An index an older codegraph built is rebuilt even while a codegraph
  server runs.
- `buracle mem capture --pending`, the fix `buracle doctor` names for sessions whose memory capture is owed, now takes
  them at once. It waited 3 hours like a session end does, so the doctor's warning could not be cleared.
- Codex 0.172, omp 19.4 and OpenCode 2.4.3: the host-limit probes match Codex 0.172, omp 19.1+ gets
  `tools.commands: false` next to `tools.xdev: false`, and OpenCode's `<background-result>` subagent reports reach
  the review check (H19).

## 1.0.0

The first stable release and the public launch.

### Added

- The guide at [stack.buracle.dev](https://stack.buracle.dev), in English and Turkish. It covers installing, the
  workflows, the memory, the Console, the guards, the tools, what each harness gets, the `buracle` command and updating.
- A 40-second introduction video on the guide's home page.
- A one-time notice after `buracle update` that points to the guide.

### Changed

- The install command is `curl -fsSL https://stack.buracle.dev/install.sh | bash`. The `install.sh` attached to each
  GitHub release still works.
- `README.md` and `README.tr.md` are short start pages. The reference they held (settings, guards, the harness table,
  host limits, commands) moved to the guide.
- The host-limit rows of `buracle doctor` point to the guide's Harnesses page.
- Versions count up from 1.0.0: the next releases are 1.0.1, 1.0.2 and so on.

### In this release

- One setup in `canonical/` for Claude Code, Codex CLI, OpenCode, Oh My Pi, Qwen Code, Pi and AGY CLI, written by
  `buracle install` as a transaction with a backup, a journal, an ownership ledger and a rollback per harness.
- One memory in a CortexDB file, with a brain for each project and one for you, shared by every harness through the
  `buracle-memory` MCP server.
- The `/requirements`, `/plan-build`, `/goal-build` and `/bugfix` workflows with approval gates, test-first work for
  behavior changes, independent reviews and a stop guard that holds a plan's turn until it is verified.
- Guards that deny catastrophic commands, ask before hard-to-undo ones and mask secrets.
- Nine MCP servers, six language servers and the Buracle Stack Console at `http://localhost:41777`.
