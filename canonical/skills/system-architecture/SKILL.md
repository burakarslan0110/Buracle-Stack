---
name: system-architecture
description: "Architecture judgment, technology-agnostic: quality-attribute trade-offs, boundaries, distribution costs, failure domains, reversibility, decision records. Use when designing systems or making structural decisions."
when_to_use: "Designing a new system or service, splitting or merging services, choosing an architecture style or a datastore, module boundaries, sync versus async integration, failure domains, architecture decision records (ADRs), design reviews."
invocation: implicit
user-invocable: false
mcp: []
short-description: "Architecture judgment: trade-offs, boundaries, failure domains, ADRs"
---

# System architecture

## Philosophy
Architecture is the set of structural decisions that are expensive to reverse, made on purpose under explicit quality goals and constraints. It is not a pattern catalogue. Every choice buys one quality by paying another, so the job is to make those trades visible, tie them to measurable scenarios and keep them cheap to revisit. Default to the simplest structure that satisfies the evidenced drivers, put boundaries where meaning and change actually diverge, and keep a written record of why, so later readers (human or agent) neither blindly obey nor blindly reverse.

This skill teaches reasons, not recipes. Any technology or vendor framework named anywhere is an illustration, never a recommendation.

## Three questions that scale every rule
1. Stakes: what does an outage or a wrong answer cost, in money or harm?
2. Reversibility: is this a two-way door (cheap to undo) or a one-way door (public contract, data model and tenancy, identity, residency)?
3. Independent oracle: which measurable scenario or real measurement would show this design is wrong, rather than my own argument for it?

One-way doors deserve early, careful decisions and a written record. Two-way doors deserve a decision with about 70 percent of the information, not a committee.

## Principles
**1. Everything is a trade-off; make 'it depends' rigorous.** Unranked qualities turn choices into taste, and optimizing one quality silently degrades another. Tie the design to prioritized scenarios and name, for each option, which quality it sacrifices. Formal methods exist for this, but a one-page version (top three to five scenarios, the options, what each sacrifices) suits a small system. Not when: running heavyweight evaluation on a small system is over-ceremony.

**2. A few requirements shape the structure; make them testable scenarios.** 'Scalable', 'secure' and 'fast' cannot be verified or traded. A scenario names the source, stimulus, environment, affected part, response and a response measure; include change scenarios (effort to modify). Take targets from user needs, not from current performance, and remember that 100 percent targets are unrealistic and costly. Not when: early on the numbers are guesses; label them provisional assumptions and re-measure.

**3. Draw boundaries around meaning and change.** In a large domain one unified model stops being feasible, so each bounded context keeps its own consistent model and relationships are mapped explicitly. Modularity should follow the pattern of change: two units that keep changing together should merge, and each unit owns its data. Not when: early boundaries are guesses and are costly to move across services; start coarse and learn.

**4. Dependencies point inward: domain logic must not depend on volatile edges.** Logic entangled with UI or storage blocks automated testing and substitution. Abstract only what is volatile or must be tested in isolation. Not when: thin CRUD with no domain logic, where extra layers are pure carrying cost.

**5. Distribution is a cost; pay it only for a demonstrated driver.** Remote calls are slower and fail, consistency becomes eventual, and operations get harder. Most successful distributed systems began as a monolith that grew too big, and the majority of systems should be a single deployable application. Not when: independent deployment, a very different scaling profile, fault or regulatory isolation, or team autonomy is evidenced, or you are replacing a well-understood system with stable boundaries and an experienced team.

**6. Design failure domains and blast radius explicitly.** Components fail, synchronous chains multiply downtime, and retries stacked across layers amplify load (three retries at five layers is 243 times the load). Use bounded timeouts, capped jittered retries and idempotent operations; isolate failure domains so one failing cell leaves the rest untouched. Not when: isolation and redundancy cost money, so buy only what the availability objective justifies. An internal batch tool does not need cells.

**7. Know where truth lives; state consistency needs per invariant.** Each datum has one authority; caches and replicas are derived copies with a staleness bound. Reason per operation, not per database: consistency labels such as 'CP' or 'AP' mislead because they ignore latency and use a narrow meaning of consistency. 'Exactly-once' is a scoped guarantee; default to at-least-once delivery plus idempotent consumers. Not when: money, safety and uniqueness invariants warrant strong consistency inside one transactional boundary, so draw boundaries so such invariants never span the network.

**8. Classify decisions by reversal cost; decide at the last responsible moment.** Speculative generality has four costs: build, delay, carry and repair. Cheap to reverse: decide. Costly to reverse and information is still arriving: defer behind an interface. Costly and no information is coming: decide and record. Not when: deferring helps only while information is arriving, and keeping software easy to change is not speculative generality.

**9. Guard the architecture with automated checks; migrate incrementally.** Architectures decay silently. Encode crisp, checkable properties (dependency rules, latency budgets, security scans) as automated fitness checks, and keep judgment-based choices as guidance. Replace legacy by the strangler pattern in small slices rather than a big-bang rewrite, which most often fails.

**10. Architecture and organization co-evolve.** Designs copy the communication structure of the organization, and technology-layer teams make simple changes cross-team. Cognitive load is a design limit for teams. Not when: one small team gets no benefit from service-per-team, and you should not reorganize to fit a fashionable pattern.

**11. Cross-cutting qualities are architectural drivers, decided early.** Security, observability, operability, cost, compliance and sustainability constrain structure (data placement, trust boundaries, deployment units) and are expensive to retrofit. Review lenses published by cloud vendors prompt good trade-off conversations, but they lean toward managed services and are not the architecture.

**12. Communicate by views; record decisions with alternatives.** Without recorded motives readers face blind acceptance or blind reversal. Use hierarchical views per audience (context, containers, components) plus a runtime view for the riskiest flow, each at one abstraction level with labeled relationships. Record only architecturally significant decisions: context, options considered, decision, consequences, status, and the measurable change that would reopen it. Supersede records rather than editing them.

## Decision heuristics
- Monolith, modular monolith, services or serverless: default to a modular monolith with enforced module boundaries and per-module data ownership. Extract a service only for an evidenced driver: release cadence blocked by coupling, an orders-of-magnitude different scaling profile, fault or regulatory isolation, or team count beyond one codebase. Prerequisites: automated deployment, monitoring and failure handling. Managed or serverless compute fits spiky or idle-heavy load and thin operations capacity; check sustained cost, platform limits and exit cost.
- Sync or async: sync when the caller needs the answer now and failure should propagate. Async for temporal decoupling, burst absorption and fan-out, accepting eventual consistency, duplicates, ordering and harder debugging. Ask what a user may see stale and for how long, who retries, and what happens on duplicate or reorder.
- Caching: add only against a measured objective miss; name the source of truth, staleness bound, invalidation owner and cold-start behavior.
- Build or buy: buy commodity, non-differentiating capability; build what differentiates. Weigh cost of operating (not licence), portability, exit cost, compliance and team skill. Vendor advice to use managed services is directionally useful but commercially interested.
- Technology selection: score against the top quality scenarios, team skills, operability, maturity and exit cost; prefer boring for non-differentiating parts; run a time-boxed spike on the riskiest scenario; record rejected options.
- Duplicate or share: share a library or model only when meaning and change rate are the same; across bounded contexts prefer explicit mapping.
- Cost, reliability, performance, security: make each trade explicit, ask which scenario sets the ranking and who pays for the extra nine.

## Where AI agents go wrong (review heuristics, not measured rates)
Mostly practitioner observation; no measured rates exist for architecture work.
- Silent assumption-filling: inventing user counts, data volumes, compliance regimes, budget and team size, then presenting the design as fact. State, label and ask.
- Fashion defaults: microservices, event sourcing or a service mesh chosen first; imagined scale (design for 100x with no data); naming a database or platform before stating quality goals.
- Adjectives instead of scenarios ('highly available', 'secure') with no owner or measure; forgotten cost, compliance and operability.
- Local plausibility, global drift: each change looks fine while structure erodes; recorded intent is what prevents implementation details being treated as foundational rules.
- Over-obeying stale decisions, or treating a retrieved record as governing when it does not apply; piling justification into records. Use statuses (accepted, proposed, superseded) and stop and ask when a task conflicts with an accepted decision.
- Classic anti-patterns an agent will reproduce: distributed monolith (shared database, lockstep releases, chatty synchronous calls), technology-layer or entity-per-service boundaries, reliability hand-waving (no timeouts, unbounded retries), unscoped 'exactly-once' claims, big-bang rewrites, one diagram mixing abstraction levels, treating the first design as final.
- Over-ceremony: full evaluation rigor on a small system.

## Establish before building
Ask in priority order, only what changes the design. If unanswered, state an explicit assumption, choose the more reversible option and flag it.
1. Purpose, users and criticality.
2. The top three to five quality attributes with numbers (latency, availability, durability, throughput and growth, security level), measured versus guessed.
3. Constraints: regulation, residency, existing systems and contracts, mandated platforms, deadline, build and run budget.
4. Team: size, skills, operations maturity, number of teams.
5. Expected change: a volatility map and the one-way doors.
6. Failure tolerance: acceptable data loss and downtime, degraded-mode behavior.
7. Data: sources of truth, volume, sensitivity, retention, consistency needs per invariant.
8. Lifecycle: prototype or long-lived, migration from what.
9. Existing decisions, standards and guardrails, and their status.

## Protocol for 'design a system'
Questions first (only those that change the design). Then deliver: assumptions and constraints; ranked scenarios; context and container views plus a runtime view of the riskiest flow; options with trade-offs against the scenarios and one recommendation; records for significant decisions with consequences and revisit triggers; risks, open questions and one-way doors; proposed automated checks. Do not assume scale, compliance regime, budget, team skills, a mandated vendor, or that microservices, events or multi-region are needed. Do not expand scope beyond the ask.

## Guardrails to ask the human to enforce mechanically
Ask for automated dependency-rule checks, performance and objective budgets in CI, decision records stored in the repository with statuses, and review of any change that touches an accepted decision.

## Definition of done
- Constraints, assumptions and unknowns are listed and labeled; each assumption has an owner or a plan to verify.
- Top quality goals are scenarios with response measures, each mapped to the decision that serves it and the trade paid.
- Significant decisions have records with status; at least two real alternatives were compared, including the simplest thing, with reasons for rejection.
- Boundaries are justified by domain or change reasons, each datum has one owner and dependency direction is stated and checkable.
- A failure analysis exists: failure domains, timeouts, retry and idempotency policy, degraded mode, recovery objectives.
- Views exist per audience at consistent abstraction levels.
- Automated checks exist for properties that matter; judgment-only decisions are flagged as guidance.
- A cross-cutting review (security, privacy, observability, cost, operability) records explicit trade-offs; a reversibility map flags one-way doors; the migration path is incremental; revisit triggers are recorded.

## Shelf life
Stable: trade-off reasoning, quality scenarios, bounded contexts, the cost of distribution, failure-domain design, reversibility, organization-architecture coupling. Contested or dated: vendor review frameworks, microservices-versus-monolith evidence (thin on both sides), blog anecdotes of reversals. Do not use anecdotes as evidence.