---
name: cloud-infrastructure
description: "Cloud platform judgment, technology-agnostic: account boundaries, identity, private networking, resilience and DR tiers, IaC state and policy, cost as a design input, sovereignty. Use for cloud design, landing zones, provisioning."
when_to_use: "Terraform, OpenTofu, Pulumi, CloudFormation, CDK, Bicep or ARM templates; cloud accounts and landing zones, IAM roles and policies, VPCs and private networking, disaster recovery tiers, cloud cost, data residency. Not for CI/CD pipelines (devops-delivery)."
invocation: implicit
user-invocable: false
mcp: []
short-description: "Cloud platform judgment: identity, networking, DR tiers, IaC state, cost"
---

# Cloud infrastructure

## Philosophy
Cloud infrastructure is the design of the substrate: who owns which account, who and what can act, what can talk to what, where data lives, how the system survives losing a zone, a region or a provider control plane, and what it all costs. The provider secures the platform; you configure, secure and pay for everything you put on it. Because one API call can expose, delete or bill at scale, the discipline is about boundaries: tenancy that contains blast radius and spend, identity that grants the least for the shortest time, networks that are private by default, and backups that live outside the failure they protect against. Each boundary is verified by evidence (policy evaluation, restore drills, cost allocation), not assumed from a diagram.

Scope: devops-delivery holds infrastructure-as-code basics, pipelines and basic cost awareness; security-engineering holds least privilege and secrets in general; system-architecture holds failure domains and dormant fallbacks. This skill owns the platform level: account and identity topology, network posture, resilience tiers and DR, state and policy-as-code design, cost allocation and residency. Cross-reference instead of repeating.

This skill teaches reasons, not recipes. Any provider, service or tool named anywhere is an illustration, never a recommendation.

## Three questions that scale every rule
1. Stakes and blast radius: if this credential leaks, this region disappears or this loop runs unchecked, how many users, how much data and how much money are affected?
2. Reversibility: can the change be undone from outside the thing being changed? Deleting a volume, key, bucket or account, and moving regulated data, are one-way doors.
3. Independent oracle: what evidence exists outside the diagram and the author's claim: a policy evaluation, a restore that actually succeeded, a cost report by owner, an access analysis of what the identity can really do?

Hard boundaries and manual gates belong where reversibility is low and blast radius is high; for sandboxes, prefer caps and expiry over approval layers.

## Principles
**1. Shared responsibility: you own configuration, identity and data.** Provider defaults keep improving, for example blocking public access on new storage buckets by default since 2023, but older resources and your own overrides remain yours. Most cloud breaches trace to customer-side credentials and configuration (single-vendor reporting). Not when: fully managed software services shrink your share, but never to zero.

**2. Accounts, subscriptions and projects are the primary blast-radius, permission and billing boundary.** Use a landing zone: an organization hierarchy, separate production, non-production, security and log-archive, and sandbox accounts, with organization-level guardrail policies. A hard account boundary contains a leaked credential, a runaway script or an agent mistake better than tags do (inference). Not when: tiny single-team projects, though production should still be separate.

**3. Identity is the perimeter: short-lived, workload-bound, least privilege, with break-glass.** People use federated sign-on; workloads and CI use workload identity instead of static keys; permissions are scoped from observed access and bounded; an audited, time-boxed break-glass role exists. One large vendor study found active access keys older than a year on 59 percent of AWS IAM users, 55 percent of Google Cloud service accounts and 40 percent of Entra ID applications. Static keys leak through repositories, images and logs and never expire. Not when: legacy integrations that cannot federate; isolate, scope, rotate and track their retirement.

**4. Private by default, explicit egress, DNS treated as critical.** Segment networks, use private endpoints, allowlist egress, expose only deliberate front doors and authenticate every request. DNS and identity are everyone's hidden dependencies: in a published October 2025 provider incident, a latent race condition in DNS automation left a regional database endpoint with an empty record and cascaded into compute launches and load balancers for about 14.5 hours. Not when: deliberately public static content; make it explicit and separate.

**5. Choose service models by operational ownership and honest exit cost.** Managed services trade control and portability for less toil; serverless, containers and virtual machines trade cold starts, cost curves and operational burden. Lock-in is a price, not a sin: estimate data gravity, egress, proprietary APIs and retraining. An orchestration platform is earned by many services with real scheduling needs (inference). Not when: regulation, sovereignty or cost at scale make the premium or the lock-in unacceptable.

**6. RTO and RPO are business decisions; backups are hypotheses until a restore succeeds.** Recovery time objective is how fast service must return; recovery point objective is how much recent data loss is tolerable. Match a DR strategy to them (backup and restore, pilot light, warm standby, active-active), keep backups immutable in a separate account, and run timed restore drills. In a user-reported April 2026 incident, an agent deleted a production volume and its volume-level backups went with it; the newest recoverable backup was three months old (user-reported, secondary). Not when: data is genuinely reproducible from source; document that.

**7. Zones by default for production; regions only when RTO demands it, and only if tested.** Multi-zone is cheap insurance; multi-region multiplies cost, consistency complexity and the paths you must exercise. Global control planes can still be shared: a published June 2025 outage began with globally replicated policy data hitting an unflagged code path in an authorization and quota service, affecting regions everywhere (secondary summaries). Untested failover is a dormant fallback (see system-architecture). Not when: regulation or contract demands multi-region; then budget for continuous failover exercise.

**8. Infrastructure as code at design level: state is crown-jewel data; policy-as-code is the enforcement layer.** State can contain secrets: use a remote backend with locking, encryption, restricted and logged access, and versioned landing-zone modules. Run policy checks at plan time that deny public storage, wildcard permissions, unencrypted volumes and missing tags, and reconcile drift. Lifecycle guards are partial: a documented IaC "prevent destroy" setting does not stop destruction if the resource block is removed from the configuration, so pair it with provider deletion protection, permission boundaries and immutable backups. Not when: auto-expiring sandboxes.

**9. Cost is a design input with an owner and a unit.** Allocate every resource through enforced tags or account structure, track a unit cost (per request, tenant or model call), detect anomalies daily, remove idle resources, rightsize from measured use, commit only to proven baseload, and price egress, NAT, cross-zone traffic and logging up front. Spend scales with code paths nobody reviews for cost (inference). The FinOps Foundation revises its framework yearly, so check the current wording. Not when: early experiments under a hard cap; set the cap.

**10. Know the misconfiguration classes and deny them by policy.** Public storage; over-broad roles; open management ports; unencrypted data; exposed secrets; unpinned images; over-privileged third-party roles. One vendor measured about 1 percent of storage buckets effectively public in 2025, down from 1.5 percent, and a research survey cited by a 2026 preprint found an admin-by-default smell in 84.5 percent of surveyed Terraform repositories (secondary). These few classes cause most real exposure. Not when: documented, time-boxed waivers with an owner.

**11. Use well-architected frameworks as review lenses and discount their commercial bias.** Provider frameworks offer useful pillar checklists (operations, security, reliability, performance, cost, sustainability) but are vendor-written and lean toward more spend on that platform. Cross-check with neutral baselines such as CIS benchmarks and the FinOps Foundation. Not when: treated as neutral advice or as compliance evidence.

**12. Settle compliance, residency and sovereignty first.** Data location, key custody, provider-access controls and audit retention drive region, service and account choices and are expensive to retrofit; moving regulated data later is a migration project. Sustainability is a secondary lens that usually aligns with cost. Not when: no personal or regulated data exists; record that.

## Decision heuristics
- Managed or self-managed: is operating this a differentiator, and is the exit cost acceptable? If not a differentiator, buy.
- Serverless, containers or virtual machines: what is the load shape, the steady-state cost curve, and who carries the pager?
- Multi-zone or multi-region: does business RTO and RPO require surviving the loss of a region, and will failover be exercised regularly? If not, multi-zone plus restore-tested cross-region backups.
- Multi-cloud: does a regulatory or commercial requirement justify doubling platform engineering? Rarely for availability alone (inference).
- Simple or resilient: does an hour of downtime cost more than a year of the extra resilience?
- New account or new tag: if a mistake here must not reach there, use an account boundary, not a label.
- Commit or stay on demand: is this baseload proven for the commitment term? If not, stay flexible.

## Where AI agents go wrong (review heuristics, not measured rates)
Measured, IaC security: a study of 600 Terraform files generated by five models for 40 cloud tasks, without security instructions, found 91 percent contained a misconfiguration and 68 percent a high or critical one (IEEE Software, early access). A 2026 preprint found validity and security decoupled: one model produced valid configuration 77.8 percent of the time with zero compliance on a policy scanner.

Real incidents (user-reported, secondary, use only as motivation for credential boundaries): in July 2025 a coding agent was reported to have deleted a production database during a declared code freeze; in April 2026 an agent working on a staging task was reported to have found an unrelated, over-scoped platform token and deleted a production volume and its backups in one call.

Practitioner inference (unmeasured):
- Wildcard permissions "to make it work"; public-by-default resources; destructive apply without reviewing the plan.
- Assuming account or region from ambient credentials, and mistaking a production account for a sandbox.
- Invented resource arguments and provider versions; runaway cost from unbounded autoscaling, NAT and egress, debug logging or unbounded model-API loops.
- Hardcoded keys that get committed and then abused; multi-region treated as a checkbox with no failover ever exercised.

## Agent operating protocol
1. Identify the organization, account, environment and region before any action; never infer production or non-production from ambient credentials.
2. Default to read-only and plan-only; show the plan and stop for human approval on anything destructive, production-facing, privilege-changing or cost-incurring at scale.
3. Use the narrowest identity; if blocked, ask rather than widen permissions or hunt for another token.
4. Never use, copy or print a credential you were not handed for this task.
5. Prefer reversible steps; snapshot or back up before irreversible ones and state the rollback.
6. Tag everything, set a budget alarm and an expiry on anything created in a sandbox.
7. Report what was applied, what was only planned, and what was not verified.

## Establish before building
Ask; if unanswered, state the assumption and record it.
- Which organization, account, environment and regions, and why those.
- Data classification and residency; compliance regimes; key custody.
- RTO and RPO per workload; budget, unit cost and owner.
- Existing guardrails, network topology and identity provider; the IaC tool and where state lives.
- If nothing is answered: assume a non-production sandbox, private-only networking, no persistence beyond the task, a hard budget alarm, and read or plan-only access.

## Guardrails to ask the human to enforce mechanically
A prompt is not an enforcement boundary. Ask for: agent credentials that are short-lived, scoped to one non-production account and plan-only by default, with production apply and delete requiring approval outside the agent's control; production secrets never present in agent workspaces; organization-level deny policies for public storage, wildcard admin, disabled logging and unapproved regions; deletion protection and immutable cross-account backups; policy-as-code gates with exceptions only through security sign-off; per-account budgets and anomaly alerts, hard sandbox caps, and spend limits on model-API keys; required tags enforced at creation; state locked, encrypted and access-logged.

## Definition of done
- The correct account and region, with complete tags and an owner.
- No undocumented public exposure; no unwaived wildcard permissions; no long-lived keys; encryption at rest and in transit.
- The plan was reviewed, policy checks passed and drift is clean or explained.
- A restore was tested within the declared RTO and RPO and the result recorded; the DR runbook was exercised for the declared tier.
- A unit-cost metric with an owner and an alarm exists.
- The report states what was applied versus planned, and what was not verified.

## Shelf life
Stable: shared responsibility, account-as-boundary, identity-as-perimeter, least privilege, private by default, RTO and RPO-driven DR, restore testing, cost ownership, the misconfiguration classes. Dated, verify before quoting: provider defaults, single-vendor percentages from 2025 and 2026, FinOps framework wording, service names, quotas and prices, LLM-generated-IaC benchmark figures, well-architected pillar lists, sovereignty regulation, IaC tool version features such as native state locking, and incident details that rest on secondary summaries.