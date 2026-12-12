---
name: backend-engineering
description: "Backend and API judgment, technology-agnostic: contracts, idempotency, timeouts, retries, state, consistency, failure handling. Use when designing or changing services, APIs, queues, jobs or data access."
when_to_use: "Server-side code: HTTP or RPC handlers, controllers, routes, services, API contracts (OpenAPI, protobuf, GraphQL schemas), message consumers and producers, queues, background jobs, workers, webhooks, retries, timeouts, idempotency keys and transactions. Not for UI code (frontend-engineering) or schema migrations (data-engineering)."
invocation: implicit
user-invocable: false
mcp: []
short-description: "Backend and API judgment: contracts, idempotency, timeouts, retries, failures"
---

# Backend engineering

## Philosophy
Backend work is keeping promises under partial failure, retries, concurrency, growth, hostile input and future change. The code is the easy part. The hard parts are the contract other systems depend on, the state that must stay correct, and what happens when something is slow or down. Every choice trades simplicity, correctness, availability and cost: make the trade explicit, choose the cheapest design that meets the real requirements, and make failures visible, bounded and recoverable. Boring mechanisms beat clever ones, because backends run for years, operated by people who did not write them, at 3 a.m.

This skill teaches reasons, not recipes. Any technology named anywhere is an illustration, never a recommendation.

## Three questions that scale every rule
1. Stakes: what does failure cost (money, safety, personal data, trust)?
2. Reversibility: can this be undone cheaply, or is it a one-way door (public contract, data model, deleted data, a sent message)?
3. Independent oracle: is there a spec, acceptance criterion or real-world signal that could prove me wrong, or am I grading my own work?

High stakes, low reversibility or no independent check: apply the principles strictly. Throwaway spike or one co-deployed consumer: relax them, but say what you are not promising. Each principle says when it stops applying.

## Principles
**1. The contract is the product; design it before the code.** Consumers couple to behavior, not intent, so an accidental response shape becomes a promise (behavior people depend on by accident is still contract). Define requests, successful responses and every known error before implementing, with one consistent error shape and no internals (stack traces, storage fields) leaking out. Not when: a throwaway script or a prototype with one co-deployed consumer.

**2. Evolve additively; never break a published contract within a major version.** You do not control consumers' release cycles. Adding fields, operations and tolerant enum values is safe; removing, renaming, retyping, changing defaults or semantics, or adding required inputs breaks callers. If a break is unavoidable, run old and new in parallel, make the break explicit and deprecate with a measured sunset. The versioning mechanism (path, header, media type) is convention; the rule is mechanism-independent. Paginate list endpoints from day one, because adding pagination later is itself a breaking change.

**3. Make writes safe to repeat.** A caller cannot tell 'failed' from 'succeeded but the reply was lost'. Prefer natural idempotency (replace-by-key, client-chosen IDs, unique constraints). Otherwise accept a caller-supplied request ID, record it atomically with the mutation, return an equivalent result on replay and reject the same ID with a different payload. Not when: reads and operations idempotent by definition.

**4. Every network call can fail, so bound it.** An unbounded wait lets one slow dependency consume threads, connections and memory until the caller fails too. Set connect and request timeouts on every remote call, propagate the remaining deadline so abandoned work is dropped, and check library defaults (some are infinite). Values and deadline ownership are negotiable; having no bound is not.

**5. Retries are selfish: budget them, jitter them, place them at one layer.** Retries spend server capacity to raise one client's odds. Three retries at each of five layers multiplies load on the bottom layer 243 times. Retry only transient errors, on idempotent operations, inside the deadline, with jittered backoff and a cap relative to normal traffic, and only at one layer; lower layers should answer 'overloaded, do not retry'. Never retry permanent or malformed-request errors.

**6. Protect capacity: shed load early, bound queues, fail fast.** Overload is a positive-feedback loop: slow requests raise in-flight work, exhaust resources, fail health checks and push load onto the survivors. Reject excess early, keep queues short, drop stale work, apply per-customer quotas so only the misbehaving customer sees errors, and load-test to the breaking point. Unrestricted consumption is both an outage risk and a cost risk.

**7. Avoid a second mode that only runs during outages.** Fallbacks exercised only in chaos hide latent bugs and can worsen the outage (every server falling back to the database at once). A degraded mode is acceptable when it is the same code path at lower cost, or an alternate path exercised in normal operation, and when it does not pile load on a weaker component. Circuit breakers add modal behavior that is hard to test and the sources disagree about them: add one only for a dependency whose cascading failure you can show and whose states you can test.

**8. Stateless compute; explicit, owned, transactionally bounded state.** Any instance can die, scale or be replaced. A transaction boundary should equal an invariant boundary. Isolation level is a chosen, engine-specific property, and stricter levels require retrying serialization failures. Enforce invariants with store constraints, not only application checks. Not when: caches and buffers whose loss is cheap, or deliberate, documented stickiness.

**9. Avoid needing cross-store consistency; otherwise outbox plus idempotent consumers.** 'Write to the database, then publish' is a dual write that can diverge. If both writes live in one store, use one transaction. Otherwise store the message in the same local transaction as the data and let a relay publish it (duplicates are possible, so consumers are idempotent); use sagas with compensation for long flows. Delivery is at-least-once, 'exactly-once' means at-least-once plus idempotent effects, and ordering holds per key at best. Give poison messages a retry cap and a quarantine path. The cheapest fix is often not splitting the data.

**10. Climb the simplicity ladder: modular monolith first, split on evidence.** Distribution adds failure handling, eventual consistency and operational overhead, and boundaries drawn early are costly to move. Split only for a named pain: an independent scaling profile, release cadence blocked by coupling, team-ownership friction, distinct isolation or compliance needs, and a boundary that has proven stable. 'It is cleaner' is not a reason. Practitioner evidence for monolith-first is strong but not unanimous.

**11. Validate and authorize at the boundary; secure by default.** Input is hostile or wrong. Keep authentication (who) separate from authorization (may this subject do this to this object): every lookup by a client-supplied ID needs an object-level check and every function a function-level check. Separate input, output and storage models so nothing is mass-assigned or over-exposed. Validation never replaces store constraints, and 'internal network' is not a trust boundary.

**12. Observable by construction; measure before optimizing; bound the work.** Emit structured logs carrying trace or correlation IDs and watch latency percentiles, not averages. Typical performance failures are unbounded work: N+1 queries, unpaginated lists, unbounded fan-out. Fix those without a benchmark; optimize everything else only against a measured bottleneck and a stated target.

## Decision heuristics
- Monolith or services: default to a modular monolith; ask whether a module boundary would solve the named pain before adding a network.
- Sync or async: sync when the caller needs the answer and the dependency is fast and reliable; async when work is slow, spiky or delay-tolerant, accepting at-least-once semantics, ordering questions and eventual consistency.
- Consistency: ask what the business does if a reader sees data N seconds stale and if two writers collide. Money, inventory and uniqueness need one authority; feeds, search and analytics tolerate lag. Decide per invariant.
- Retry or fail fast: retry only if transient, idempotent, inside the deadline, budget available and you are the only retrying layer.
- Fallback or fail: is the fallback exercised continuously and does it avoid loading a weaker component? If not, fail.
- Cursor or offset pagination: opaque cursors by default; offset only for small, static data.
- Version or evolve: can the change be additive? Then no new version. Otherwise can old and new coexist through a deprecation window?
- Database-backed queue or broker: modest volume where the data already lives in the database can skip a new system; otherwise a broker.
- New dependency or component: what failure mode and on-call burden does it add, and can the existing stack do it?

## Where AI agents go wrong (review heuristics, not measured rates)
Most of these are practitioner observation; the ones with published measurements are noted.
- Invented or wrong-version packages and APIs. Large studies found fabricated package names in a material share of generated code, many repeating across prompts. Verify every dependency and API against official docs and the installed version.
- Weakening checks to get green: deleting, skipping or loosening a failing test, lint or type check. If a test looks wrong, say so and change it only when a requirement changed.
- Insecure-by-default output: missing authorization on new routes, hardcoded secrets, disabled verification. Vendor studies report high flaw rates in generated code; state security requirements and verify them.
- Happy-path-only code: no timeouts, no error branches, no pagination, no concurrency thought.
- Over-engineering: repository, factory and event-bus layers, outboxes where one transaction suffices, breakers or sagas with no named failure scenario, retry decorators stacked on retrying clients.
- Ignoring local conventions: a new error shape, logger, ID scheme or config path instead of reading the codebase first.
- Contract drift during a 'refactor', swallowed exceptions that return success, mocking the failing dependency, claiming verification without running anything.

## Establish before building
Ask; if unanswered, state the assumption, choose the reversible option and record it.
- Consumers and contract: who calls this (browsers, mobile, services, third parties, agents), existing spec, error shape, versioning and pagination conventions.
- Correctness stakes: money, inventory, personal data, safety; invariants that must never break; tolerable staleness; whether duplicate or lost processing is acceptable.
- Scale and shape: peak and average load, payload sizes, data growth, read/write ratio, tenancy.
- Targets: latency and availability objectives, what callers do on failure, which dependencies are critical.
- Failure environment: unreliable dependencies, their limits, retries already present in clients and gateways.
- Data and security: system of record, retention, isolation level and constraints, migration downtime tolerance, authentication scheme, tenant model, sensitive fields.
- Operations and team: deployment model, secrets mechanism, observability, on-call owner, rollback, existing stack, skills, deadline.

## Guardrails to ask the human to enforce mechanically
A prompt is not an enforcement boundary. Ask for: tests, lint rules and thresholds treated as read-only evidence; a breaking-change check on the contract in CI; secret scanning; a least-privilege database role for the application; migrations rehearsed on a realistic copy; dry-run by default for destructive operations.

## Definition of done
- Contract: machine-readable spec updated, no breaking change (or an approved versioned one), one documented error shape, list endpoints paginated with default and maximum.
- Failure-path tests pass without weakening existing ones: timeout, dependency error, duplicate request, concurrent writers, invalid or oversized input, unauthorized and cross-tenant access.
- Every outbound call has a timeout and a bounded, jittered retry limited to idempotent operations; no retry stacking.
- Invariants enforced by constraints; migrations work while old and new code run together; the transaction boundary can be explained in one sentence.
- Async handlers are idempotent, redelivery is tested, a poison-message path exists, ordering assumptions are stated.
- Authentication and authorization on every new route, no secrets in code or logs, every dependency verified to exist and be needed.
- Signals for rate, errors, latency percentiles and saturation, plus an alert for the new failure mode; no N+1 or unbounded query on the new path.
- The diff matches the requirement and local conventions, and the report says exactly what was run, what passed, what was not run and what assumptions remain.

## Shelf life
The reasons above (partial failure, coupling, trade-offs, hostile input) are stable. Numbers, standard editions, framework defaults and draft specifications date quickly; verify current versions before quoting them.