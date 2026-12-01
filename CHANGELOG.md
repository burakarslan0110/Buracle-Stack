# Changelog

Buracle Stack follows [semantic versioning](https://semver.org). CI publishes every release on `main` with a tag
`v<version>` and the install script attached; the GitHub release notes list each change.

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
