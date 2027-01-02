---
title: Memory
description: How the shared memory works, what a session loads and saves, how backups work and how to keep things out of it.
order: 4
---

Every harness shares one memory. It is one [CortexDB](https://github.com/liliang-cn/cortexdb) file, `~/.buracle/brain/brain.db`, with a bucket for each project and one for you, the person brain. Each harness reaches it through the `buracle-memory` MCP server, and a session sees only the current project's bucket and yours. A decision saved in Codex is there when you open the same project in Claude Code.

## What a session starts with

When a session starts, the agent gets:

- your preferences from the person brain,
- the most important memories of the project,
- a handoff, when work on the same branch was cut off in the last 24 hours,
- a health line when something in the memory is wrong.

Building this start text only reads the memory. It starts no process and writes nothing.

## What gets saved

- A preference you state as a lasting rule ("always", "never", "from now on") is saved at once, in your words.
- Before the harness compacts a conversation, the plan and todo state go into a handoff memory, so the next turn can pick up the work.
- When a session ends, one `buracle mem finalize` run writes the session memory. It then asks the model of the harness you used for the decisions, gotchas, procedures and preferences worth keeping.
- Each turn end also arms one waiting capture for the session. It runs once the session has been quiet for 10 minutes. So a session whose terminal was closed, or a session on a host with no session-end event such as AGY CLI, is captured too.
- Confident findings are stored as inferred memories, and the rest wait as captures to be filed later. A finding never changes a memory you wrote: it is stored beside it and marked as contradicting.
- `/remember <text>` saves a capture by hand.

`buracle mem capture` does the session-end work on demand. Apart from these captures and the dream below, nothing runs in the background.

## Memories that say the same

Several sessions often learn the same fact and write it in different words. After a session end, a **dream** looks for such memories in the brain of the project and in your person brain, and links them. A search then shows them as one row with their number and the number of sessions behind it, such as `3 memories say this, from 2 sessions`. In the Console the row has the same mark, and the detail view lists the other memories under **Says the same**.

- No memory is changed, merged or deleted. A link is a record of its own.
- The model only names the memories that say the same and quotes them. The code checks each pair: memories that differ in a number, a name, a negation or a condition stay apart.
- A dream makes one model call, with the same harness choice as the capture. It runs at most once an hour on this machine and once a day for each brain. It never runs while another session is being captured or waits for its capture, and it ends after 2 minutes at the latest.
- To find memories that are alike in meaning but share few words, a dream uses a small local model, [potion-base-8M](https://huggingface.co/minishlab/potion-base-8M) (MIT, about 30 MB). `buracle install` downloads it once. Only the one process that dreams loads it, for about a second, so many open terminals do not add up. It knows English best. It only proposes pairs, and without it a dream goes by the words alone.
- When you edit a linked memory, it leaves the link, because it may say something else now. A deleted memory is gone from the link too.

| To | Run |
|---|---|
| Link the memories of this project now | `buracle mem dream` |
| See what it would link, without writing | `buracle mem dream --dry-run` |
| Do the same for your person brain | `buracle mem dream --person` |
| List the runs, or take one back | `buracle mem dream --list`, `buracle mem dream --undo <run>` |
| Turn off the automatic runs | `buracle config set memory.dream false` |

Memories that an undone run had linked are not linked to each other again. `buracle mem status` shows the last dream, which harness ran it, and why it stopped if it did.

## When a capture waits

When no model can take the call, the capture waits and is tried again later. After 8 tries that were held back, it is given up, and the session memory stays.

| To see or do | Run |
|---|---|
| The last capture of this project, the last try that missed and why, and how many sessions still wait | `buracle mem status` |
| Every waiting session, with the reason of the last try and the model runners that wait | `buracle mem doctor` |
| Take up to 50 waiting sessions now | `buracle mem capture --pending --limit 50` |

A session that ended more than 14 days ago is not taken by itself any more. `buracle mem status` counts such sessions apart, and `buracle mem capture --session <id> --harness <h>` takes one by hand.

## The memory graph

The memories are linked to each other and to your code, so the memory is a graph as well as a list. Each memory links to the files it cites in `sources`, to the topics in its `about` field and to its tags. It also links to other memories: the one it replaces (supersedes), one it disagrees with and was stored beside (contradicts), one whose id it names, and memories whose text is close enough to count as similar.

Agents use these links when they search:

| Search | What it finds |
|---|---|
| `memory_search` with `files: ["src/billing/total.ts"]` | Every memory that cites the file or its folder, with no query needed |
| `memory_search` with `about: ["CortexDB"]` | Memories about a topic, and memories linked to it even when their words differ |
| `memory_search` with `around: <id>` | What the same brain recorded just before and just after a memory |

The [Console](console.md) draws the same graph. Press `G` for the network view, or open a region with `1` to `7`: its memories appear with the files, tags and topics they share, plus the memories of other regions they link to. A node grows with the memory's importance and with how often agents recalled it.

## How long memories last

| Memory | Kept |
|---|---|
| Session memories | 45 days |
| Handoffs | 14 days |
| Decisions, gotchas, procedures, knowledge, preferences | Until you retire or delete them |

You can edit, retire, restore or delete any memory in the [Console](console.md).

## Backups

- `buracle mem backup` copies the whole brain file into `~/.buracle/brain/backups/<id>/` and keeps the newest 10 copies.
- When a session ends and the newest backup is more than a day old, one more copy is taken.
- `buracle mem backup --list` shows the backups, newest first, with the buckets each one holds.
- `buracle mem restore <id> --all` puts the whole file back. `--project <slug>` or `--person` restores one bucket and leaves the others alone.

A restore first saves the current brain as a backup of its own. The brain stays on your machine and nothing is synced.

## Model calls and usage limits

The session-end capture uses the CLI of a harness you already have, so it needs no API key and calls no external API. The session's own harness goes first, then another harness you used this week. A harness is used only while its 5-hour usage is under 75% and its weekly usage is under 85%. When the model fails, hits a rate limit or returns an invalid answer, nothing is written.

To let one harness do this work, pick it under Settings in the [Console](console.md) (`S`, The memory's model), or run `buracle config set memory.runners.harness codex`. Then only that harness's CLI is called, and no other provider gets your sessions. While it has no room or is signed out, the sessions wait for it, up to 14 days. `auto` brings back the order above. While `config.yaml` has an error that hides this choice, the memory calls no model at all, and `buracle mem status` says so. The second opinion (`plan.reviews.companion`) is another setting and has nothing to do with the memory.

A failed harness CLI waits before its next call, by the kind of failure:

| Failure | What happens |
|---|---|
| Signed out | The call moves on to the next harness, and this one waits 6 hours. The session spends no try |
| Refused for good | The call moves on, and this harness waits 7 days |
| Anything else (a time-out, a network or server error) | This harness waits 30 minutes |

AGY CLI cannot turn its tools off in headless mode, so it takes the call only when you allow it with `buracle config set memory.runners.withTools true`. It then runs read-only, sandboxed and as the last choice. `buracle mem status` and `buracle mem doctor` name a CLI that this setting leaves out.

Distilled memories are written in English. The check counts the prose words only, so a name, a quote or a code word in another language does not drop a memory.

## Privacy

- Keys, tokens and passwords are masked before anything is written.
- Text inside `<private>...</private>` is never stored.
- Projects listed in `memory.exclude` are never captured or recalled. The list takes absolute or `~` paths, globs, bare folder names or the `owner/repo` of the `origin` remote. Your person memory still applies there.
- With `BURACLE_NO_CAPTURE=1` in a harness's environment, its sessions record nothing.

```sh
buracle config set memory.exclude '[~/work/client-project]'
```

## Memory from the command line

Each of the six memory tools has a CLI twin, so you and every harness can reach the memory from a terminal.

| MCP tool | CLI twin |
|---|---|
| `memory_search` | `buracle mem search "<query>"` |
| `memory_get` | `buracle mem get <id>` |
| `memory_write` | `buracle mem write --type <kind> --title "<claim>" --summary "<one line>"` |
| `memory_update` | `buracle mem update <id> --patch '<json>'` |
| `memory_status` | `buracle mem status` |
| `memory_context` | `buracle mem context` |

`buracle mem --help` lists the rest: `remember`, `capture`, `backup`, `restore`, `doctor` and `ui`.
