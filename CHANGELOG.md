# Changelog

Buracle Stack follows [semantic versioning](https://semver.org). CI publishes every release on `main` with a tag
`v<version>` and the install script attached; the GitHub release notes list each change.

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
