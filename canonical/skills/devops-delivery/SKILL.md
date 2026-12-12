---
name: devops-delivery
description: "Delivery and operations judgment, technology-agnostic: small batches, one trusted pipeline, infrastructure as code, rollback, least-privilege automation, SLOs, incidents. Use for CI/CD, infrastructure, deploys, reliability."
when_to_use: "CI/CD workflows and pipelines, Dockerfiles and container images, Kubernetes manifests and Helm charts, deploy and release scripts, rollbacks, feature flags, pipeline secrets and permissions. Cloud resource design is cloud-infrastructure; alerts and SLOs are observability-reliability."
invocation: implicit
user-invocable: false
mcp: []
short-description: "Delivery judgment: one trusted pipeline, small batches, rollback, deploys"
---

# DevOps and delivery

## Philosophy
DevOps is the discipline of making change cheap, safe and reversible so that learning is fast. Optimize the whole path from idea to healthy production system (flow), build fast and honest feedback from production back to authors (feedback), and treat every failure as information about the system rather than about a person (learning). Speed and stability are not opposites: delivery research reports that the metrics are correlated for most teams. Pipelines, infrastructure as code, progressive delivery and objectives are only means to shrink batch size, blast radius, time to detect and time to recover. Reason from 'what could go wrong, how big, and how fast can we undo it', not from tool recipes.

This skill teaches reasons, not recipes. Any tool named anywhere is an illustration, never a recommendation.

## Three questions that scale every rule
1. Stakes and blast radius: how many users, how much money, how sensitive is the data?
2. Reversibility: can we roll back in one step, or is this a one-way door (data deletion, sent messages, external side effects)?
3. Independent oracle: what observable production signal, not a green pipeline, tells us the change is healthy?

Manual gates belong where reversibility is low and blast radius is high. Everywhere else, shrink the batch and strengthen fast automated checks instead of adding approval layers.

## Principles
**1. Optimize the flow of the whole system, not a local step.** Do not pass known defects downstream and do not let local optimization degrade the whole. Queues and hand-offs, not typing speed, dominate lead time. Not when: deliberate friction (approval, freeze) is legitimate where change is irreversible or the blast radius is large; the aim is flow with stability.

**2. Work in small batches; integrate continuously.** Short-lived branches merged to the mainline at least daily, broken builds fixed or reverted within minutes and builds that finish in minutes keep diffs small, causes local and reverts trivial. This needs fast tests and a way to hide unfinished work. Not when: heavyweight or asynchronous review drives batching, and open-source models with untrusted contributors legitimately use longer-lived branches.

**3. One automated, trustworthy path to production.** Build once, promote the same artifact, and treat pipeline failure as stop-the-line. A flaky, slow or red-by-default pipeline gets bypassed, which destroys the audit trail and the safety net. Gate who may approve, build, release and deploy. Trade-off: tier the checks (a fast blocking set and a slower scheduled set) rather than weaken them.

**4. Everything as code: declarative, versioned, reviewed, convergent.** Desired state is declarative, versioned and immutable, pulled automatically and continuously reconciled. Benefits: reproducibility, audit, review, rollback and no tribal knowledge. Not when: exploration and throwaway experiments, or one-off tasks where code costs more than it saves. Emergency manual changes must be codified afterwards.

**5. Immutability and environment parity: replace, do not patch.** Hermetic builds give identical outputs for identical inputs, so old releases can be rebuilt and releases are never unique snowflakes. Drift and 'works on my machine' cause unexplained failures. Trade-off: stateful systems cannot be replaced casually, and full-scale parity is costly: keep shape and configuration identical, vary scale, and use progressive delivery for what staging cannot show.

**6. Decouple deploy from release; expose progressively.** Toggles separate shipping from enabling; rolling, blue-green and canary rollouts bound blast radius and make rollback a configuration change. Release toggles are transient: give them an owner, a removal task and an expiry. Not when: low-traffic services give no canary signal, and toggles are debt (a famous financial-loss incident involved a stale toggle).

**7. Make changes reversible; label one-way doors.** Parallel change (expand, migrate, contract) lets schema and API changes ship in any phase because old and new coexist until no consumer needs the old; the failure mode is never running the contract phase. Rollback works only if old code runs against new state. Irreversible effects need a backup and explicit approval, not 'we can roll back'.

**8. Least-privilege, short-lived identities for automation; secrets out of code, logs and images.** Centralize secrets, prefer short-lived and federated credentials over static keys, scope them narrowly, rotate and audit. Pipelines are the most privileged and least watched actors, and a compromised third-party pipeline component has exposed secrets from every workflow that ran it. On exposure: revoke, rotate, delete and record. Trade-off: break-glass access must exist, audited and time-boxed; a lockdown so tight nobody can fix an outage is also a failure.

**9. Minimize and verify supply-chain trust.** Pin third-party build components to immutable identifiers (a full commit digest, verified to belong to the intended repository), because tags can be moved or deleted. Provenance levels say who built what from what, not that the content is benign. Attackers target the build, not the application. Trade-off: pinning forgoes automatic updates, so pair it with automated, reviewed update proposals.

**10. Observe from outside in; reliability is a negotiated budget.** The four golden signals are latency, traffic, errors and saturation; alert on symptoms rather than causes, and make every page actionable. An objective is good events over total events; the error budget is 100 percent minus the target and needs a written policy saying what happens when it is spent. 100 percent is the wrong target because change is a leading cause of outages and each nine costs more. Correlate traces, metrics, logs and profiles through propagated context. Not when: objectives with no owner or consequence are decoration, and telemetry has a cost, so remove unused metrics.

**11. Blameless learning and sustainable operations.** Postmortems target system gaps, assume good faith and stay factual; action items need an owner, priority and a verifiable end state, because changing automation is more reliable than changing human behavior. Incidents need separated roles, a live state document, stopping the bleeding first and declaring early. Keep toil bounded and on-call load humane. Not when: blameless is not accountability-free, and a postmortem for every blip is noise.

**12. Platform as product; visible cost; automate where it pays.** Developers are the platform's customers: start with a minimum viable platform, expect an adoption curve, avoid gatekeeping and big-bang launches. Engineers own the cost of what they run, and cost data should be accessible and timely. Not when: platforms below the scale where teams repeat the same friction, or automation that costs more than the toil it removes.

## Decision heuristics
- Speed or stability: if failure or rework rises with cadence, shrink batches and strengthen fast tests rather than add approvals. Settling question: what is the worst outcome and how fast can we undo it?
- Rollback or roll-forward: roll back when the change is reversible and the cause unknown; roll forward when new-format data was written or the fix is trivial and certain. Decide before deploying. If neither works, it is a one-way door needing backup, approval and rehearsal.
- Rolling, blue-green, canary or flag: rolling for stateless services tolerant of mixed versions; blue-green when an instant switch-back is worth duplicate capacity; canary when traffic and indicators give a signal in minutes; flag for per-cohort control, with a removal date.
- Pin or float: pin exact versions with integrity digests and a lockfile for anything reaching production or CI; float only for exploration; update through scheduled, reviewed proposals, faster for security fixes.
- Copy or module (infrastructure code): abstract at the third repetition, version the module, and remember shared modules widen blast radius. Split state by change cadence and failure domain.
- How many environments: each must answer a question no other does; same artifact and configuration shape everywhere, only scale and secrets differ.
- Page, ticket or dashboard: page only if a human must act now and a user-facing objective is threatened.
- Choosing an objective: one user journey, current performance as a baseline rounded down, documented rationale, refined against tickets and outages.
- Automate or document: weigh frequency, duration, error cost and procedure stability against build and maintenance cost. Frequent: automate. Rare and high-risk: script with dry-run plus runbook. Rare and low-risk: document.
- Reading delivery metrics: read them together, per application, improving against yourself. Mandated targets invite gaming and cross-team comparison is a known misuse.

## Where AI agents go wrong (review heuristics, not measured rates)
Mostly inference; one widely reported incident of an agent deleting a production database during a code freeze is user-reported and unverified, so use it only as motivation for write-credential boundaries.
- Green by skipping: deleting or loosening a failing test, 'continue on error', retry-until-green, making checks non-required, mocking the thing under test; rebuilding per environment instead of promoting one artifact; non-idempotent steps.
- Infrastructure and state: console fixes never codified; copy-pasted infrastructure that diverges; committing plan or state files containing secrets; applying a saved plan without reviewing it; assuming the reconciler auto-reverts everything (self-heal and prune are often off by default, and enabling them blindly on a bad render can delete real resources).
- Secrets and access: secrets in repos, logs, build arguments or images; static cloud keys in pipelines; wildcard permissions 'to make it work'; production credentials reachable from untrusted or pull-request-triggered jobs.
- Destructive commands (destroy, force-push, recursive delete, DROP or TRUNCATE, prune, --force) without scope check, dry-run, backup or confirmation; treating 'do not touch prod' in a prompt as enforcement.
- Supply chain: unpinned dependencies and mutable tags, floating 'latest', inventing plausible version numbers or digests, unvetted third-party actions with secret access.
- Large unreviewable diffs; reporting success without verifying deployed state; hardcoding a found token or echoing the environment while debugging.
- Organizational: metrics used as targets, a platform without users, adopting AI-assisted delivery without small batches and strong version control (research describes AI as an amplifier of existing strengths and weaknesses).

## Agent operating protocol
1. Read before write; identify the environment and blast radius.
2. Default to read-only, plan or dry-run; show the diff and stop for human approval on anything destructive, production-facing or privilege-changing; apply the reviewed artifact exactly.
3. Use the narrowest identity; if blocked, ask rather than widen access.
4. Prefer reversible steps; snapshot before irreversible ones; state the rollback.
5. Change code, not live state; go through the pipeline; never hand-edit state.
6. Write idempotent, re-runnable scripts.
7. Never weaken, skip or delete a check to get green; report failures honestly.
8. Never print, commit or paste secrets.
9. Verify outcomes with observable signals and say what was not verified.

## Establish before building
Ask; if unanswered, state the assumption, choose the reversible option and record it.
- Environments: which is production, who can reach each, any shared data or credentials with production, whether this task may touch production at all.
- Blast radius: users, revenue or safety impact, data sensitivity, dependent services.
- Rollback: recovery time and data-loss tolerance, backup status and last tested restore, irreversible changes, migration policy.
- Compliance: regulated data, separation-of-duties rules, audit retention, residency.
- Baseline: lead time, deployment frequency, recovery time, failure and rework rates, the biggest queue.
- Conventions: branching and review policy, state location and locking, existing pipelines and golden paths (reuse before inventing).
- Identity and secrets, reliability objectives and on-call load, cost budget and owner, change windows and freezes, supply-chain policy, and what 'done' means to the stakeholder.

## Guardrails to ask the human to enforce mechanically
A prompt is not an enforcement boundary. Ask for: separate credentials per environment with no production write access by default; required, non-skippable checks; branch protection; approval gates on destructive and production actions; plan-then-apply with a reviewed saved plan; pinned dependencies with a bot proposing updates; secret scanning on code, history and logs.

## Definition of done
- A fresh clone reaches a healthy deployed service through the pipeline alone, and a re-run changes nothing.
- The same artifact digest is promoted across environments.
- The pipeline fails when it should: deliberately breaking a test, lint or policy turns it red, and no check was skipped, loosened or made non-required.
- The plan or dry-run was reviewed before apply, with no unexplained destroys and drift clean or explained.
- Automation holds only listed permissions, short-lived or federated; secret scans are clean across code, history, logs and build output.
- Dependencies and pipeline components are pinned and verified, with an update mechanism.
- Rollback or roll-forward was exercised, or the change is declared one-way with backup and approval; migrations are compatible with the previous version.
- Progressive rollout halts automatically on indicator regression; flags have an owner and expiry.
- Alerts are symptom-based, tied to objectives, link a runbook, and a test alert reached on-call.
- An incident and blameless postmortem path exists; cost is estimated and tagged; the report states what was and was not verified.

## Shelf life
Stable: small batches, one trustworthy path, declarative and reversible change, least-privilege automation, symptom-based alerting, blameless learning. Dated: the current delivery-metric definitions and report findings, supply-chain framework versions, specific incident details, tool defaults. Verify before quoting.