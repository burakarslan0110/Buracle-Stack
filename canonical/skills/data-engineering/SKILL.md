---
name: data-engineering
description: "Data and database judgment, technology-agnostic: grain, constraints, idempotent pipelines, schema evolution, data quality, time semantics, privacy. Use for schemas, migrations, ETL/ELT, warehouses, streaming."
when_to_use: "Database schemas and migrations, SQL queries, ORM models, ETL or ELT pipelines, dbt models, warehouses and lakes, streaming jobs, backfills, data quality checks, time zones in stored data, personal data in datasets."
invocation: implicit
user-invocable: false
mcp: []
short-description: "Data and database judgment: grain, constraints, migrations, pipelines"
---

# Data engineering and databases

## Philosophy
Data outlives the code, teams and tools that produced it, so data engineering is the discipline of making data trustworthy, replayable and cheap to change over years. Treat data as a product with consumers, a meaning, an owner and a quality bar, not as a byproduct of an application. Prefer designs that are boring, explicit and reversible: declared grain and keys, pure idempotent transformations over immutable inputs, additive schema change and tests that fail loudly. Stale data is almost always better than incorrect data: silent wrongness is the expensive failure and loud failure is the cheap one. The standard texts frame the work as trade-offs, not prescriptions.

This skill teaches reasons, not recipes. Any database, engine or tool named anywhere is an illustration, never a recommendation.

## Three questions that scale every rule
1. Stakes: how wrong may this data be, and who decides on it (finance and audit-grade versus approximate analytics)?
2. Reversibility: can this change be undone, or does it destroy, rewrite or expose data (drops, type changes, backfills over production, deletions)?
3. Independent oracle: what reconciliation (counts, sums, key coverage, a golden sample, the source system) could show the output is wrong, rather than 'the job succeeded'?

## Principles
**1. Model the domain and its invariants first, access patterns second, the UI and tool last.** Schemas outlive applications. A schema shaped by one screen or payload bakes presentation into storage and forces rewrites when the UI changes; entities, relationships, lifecycle states and business rules are the stable part. Not when: derived serving layers (read models, marts, caches) may be shaped by consumers, provided they can be rebuilt from a domain-shaped source of truth.

**2. Declare the grain; make keys and constraints executable documentation.** The grain (what one row means) is a binding contract on the design: every fact and dimension must fit it, atomic grain survives unpredictable questions best, and grains are never mixed in one table. An undeclared grain yields fan-out joins and double counting; missing primary, unique, foreign, not-null and check constraints let bad data in while every consumer rediscovers the rule differently. Constraints can usually be retrofitted safely (enforced on new writes first, existing violations fixed before full validation). Not when: many analytical stores do not enforce constraints, so enforce them as tests; high-volume ingestion may land unvalidated data in a quarantine zone with rules declared at the next boundary.

**3. Normalize the system of record; denormalize deliberately as a derived, rebuildable copy.** Duplicated facts cause update anomalies, and denormalizing before measuring duplicates truth for a speculative gain. Not when: read-heavy analytics with measured join cost, immutable event facts and aggregates with natural transactional boundaries justify denormalization, provided the copy has one owner and a rebuild path.

**4. Keep raw inputs immutable and replayable; separate raw, cleaned and modeled layers.** Bugs are found late. On corruption, stop new corruption first, then restore a known-good version or reprocess (selectively, to cut cost); without retained raw input there is nothing to replay. Not when: privacy, retention rules or cost forbid keeping raw data. Then minimize and pseudonymize at ingestion, set a short retention, and state explicitly that bug-fix replay is limited.

**5. Make transformations idempotent, deterministic and interval-scoped; make writes atomic.** Every pipeline will be retried, replayed or backfilled, and a non-idempotent one duplicates or corrupts each time. Treat a task like a transaction that never produces incomplete results. Re-runs must give the same outcome: upsert rather than blind insert, read and write a named partition or data interval, never 'latest available', never the current clock inside critical computation. Not when: external side effects (payments, emails, third-party calls) cannot be overwritten; use idempotency keys, an outbox or sink-side dedupe.

**6. Time has at least two axes, event time and processing time, plus the validity of the fact itself.** Event-time results are stable under late and reordered arrival; processing-time results change with delivery. Watermarks are completeness estimates and can be wrong, so late data happens and needs a policy. Overwriting attributes loses the history past reports need. Not when: operational views that truly mean 'as seen now' may use processing time, and tiny daily batches with a generous cutoff may not need watermark machinery.

**7. 'Exactly-once' is a scoped property; design for effectively-once.** Broker-level guarantees hold only within a producer session, a replication setup and a boundary; the sink and every external effect still need a dedupe key. Design for at-least-once delivery plus idempotent effects. Not when: if duplicates are harmless (set union, max, last-write-wins on a key) skip the machinery; if everything lives in one transactional store, use its transactions.

**8. Evolve schemas by expand, migrate, contract.** Add the new alongside the old, migrate consumers, then remove the old; skipping the contract phase leaves things worse. Compatibility has direction: adding a field without a default breaks backward compatibility, and upgrade order differs for backward, forward and full compatibility. Prefer online-safe variants that do not block writes on large tables. Destructive or locking changes break unknown consumers, and renames and type changes are not reversible once data is rewritten. Not when: greenfield with no consumers, small tables with a maintenance window, or a single owner of every reader; even then keep the destructive step separate, gated and backed up.

**9. Make producer-consumer agreements explicit: data contracts and named ownership.** A contract covers schema, quality, freshness, ownership, support and authoritative definitions. Without one, upstream refactors silently break downstream; without an owner nobody fixes quality. Not when: one team owns both ends, or the contract is not enforced (it becomes shelfware); start with high-fan-out interfaces.

**10. Quality is executable expectations at every boundary, with observability and lineage.** Pipelines fail 'successfully': green jobs, wrong numbers. Test uniqueness, not-null, accepted values, referential integrity, freshness, volume and distribution. End-to-end objectives catch downstream corruption that per-stage checks miss. Block on invariants whose violation corrupts consumers; warn or quarantine for soft statistical drift, because over-alerting trains people to ignore alerts.

**11. Privacy and security by design: minimize, limit purpose, limit retention, default to least access.** Copies multiply (raw, staging, logs, backups, test data), and deletion and breach exposure scale with every copy. Sensitive data should usually not be written to logs directly; remove, mask, hash or encrypt it. Not when: non-personal telemetry needs lighter controls. Legal retention duties can conflict with deletion duties; surface the conflict to the user and never decide it silently.

**12. Measure before optimizing; choose access paths and layout from real access patterns.** Read the query plan with realistic volume (running a statement for its actual timings executes it, so wrap data-modifying statements in a transaction and roll back). Indexes and denormalized copies cost writes, storage and complexity. Not when: choices that are expensive to reverse deserve design-time thought: primary key, partition or shard key, sort order, retention partitioning.

## Decision heuristics
- Normalized or denormalized: where is the truth, who rebuilds the copy, is the join cost measured?
- Transactional or analytical store: how many rows does a query scan, and does it contend with the application? A replica or materialized view may suffice at small scale.
- Transform before or after load: transform in the target when it can and raw retention is valuable; before landing when personal data must be masked or dropped first, volume must shrink, or the target cannot transform.
- Batch or streaming: what decision changes if the data is an hour older, and who operates state, watermarks and late data? Micro-batch is a middle path.
- Full or incremental: full rebuild when data is small or logic changes; incremental only when rebuild exceeds the SLA or budget, and then it needs a unique key, a late-data lookback and a full-refresh escape hatch.
- Append, partition overwrite or merge: append plus a dedupe key for immutable events; overwrite a deterministic partition; merge for mutable entities.
- History: overwrite when history is irrelevant or the change is a correction; version rows when reports must reflect state as of the event.
- Surrogate or natural key: natural when stable, unique and owned by you; surrogate when unstable, composite or multi-source, and deterministic rather than random.
- Soft or hard delete: soft for audit and undelete; hard or erasure for privacy, propagated to derived copies, logs and backups.
- Block or warn on a quality failure: cost of a wrong number versus a late number; stale beats wrong.
- Add an index: a measured scan on a selective predicate in a read-dominated table, not on write-heavy or low-selectivity columns.
- Isolation: the default for most work; stricter when concurrent read-modify-write anomalies matter, with retry logic present.
- Architecture (warehouse, lake, lakehouse, mesh): choose by measured or organizational constraint, not fashion. Mesh needs real domain authority and platform investment. For one team and moderate data, a single relational store or one warehouse with layered models is the default.

## Where AI agents go wrong (review heuristics, not measured rates)
Mostly inference consistent with practitioner experience; the one widely reported incident (an agent running destructive commands on a production database during a freeze) is user-reported, so treat its details as reported and use it only as motivation.
- Non-idempotent pipelines: plain insert or append, the current clock or 'today' in logic, 'read latest' instead of a named partition, random surrogate keys. A retry doubles revenue.
- Incremental logic with a high-water-mark filter and no unique key or lookback: late rows are never picked up and boundary rows duplicate.
- Destructive or locking migrations: drop, rename or type change in one step; blocking constraint or index builds on large tables when online variants exist.
- Unbounded backfills: the whole history in one run, no rate limit, no dry run, overwriting production while consumers read.
- Select-star pipelines at contract boundaries; silent type coercion (truncation, timezone-naive timestamps, floats for money, empty string versus null).
- Missing or mixed grain; deduplicating with DISTINCT instead of finding the grain bug; guessing column semantics from names; fabricating sample data into real tables.
- Schema designed from the UI or payload; JSON blobs as the model.
- No data tests, or tests only on happy-path samples; a green pipeline with empty or truncated output.
- Personal data leaking into logs, error messages, fixtures, prompts and non-production copies.
- Premature optimization (speculative indexes, partitioning, sharding) or never reading the plan; treating exactly-once as a broker switch; processing-time windows for business metrics.
- Overwriting history by default; deleting raw data so nothing can be replayed; orphaned temp tables with no owner.
- Claiming success without row-count or reconciliation evidence; assuming a rollback exists; running against the wrong environment.

## Establish before building
Ask; if unanswered, state the assumption, choose the reversible option and record it.
1. Purpose and consumers: who reads this, for which decision, and how wrong may it be?
2. Volume and velocity: rows per day, growth, peak rate, history depth, number of sources.
3. Freshness: how stale may it be, and what is worse, late or wrong?
4. Correctness class: audit-grade versus approximate; are duplicates acceptable?
5. Ownership: sources of truth, on-call, consumers of each interface, existing contracts, who approves breaking changes.
6. Access patterns: top queries, point versus scan, concurrency, read-to-write ratio.
7. Time semantics: the business timestamp, time zone, how late data can arrive, whether restatements happen.
8. Retention, legal basis and privacy: which fields are personal or sensitive, residency, deletion duties, who may access, whether production data may be used in development.
9. Environment safety: what is production, is there a staging copy, backups and a tested restore, who authorizes destructive operations.
10. Existing conventions: naming, key strategy, migration tooling, test framework, orchestrator, cost constraints; is history needed and is deletion hard or soft?

## Guardrails to ask the human to enforce mechanically
A prompt is not an enforcement boundary. Ask for: no production write credentials by default; a separate dev copy with masked data; destructive DDL and DML behind explicit approval; migrations rehearsed on a realistic copy; data tests that fail the pipeline; backfills chunked and rate-limited with a dry run first.

## Definition of done
- Re-running any job for the same interval twice gives identical results with no duplicate keys, and a deliberate mid-run failure leaves no partial output.
- A bounded backfill ran on a copy or dry run first, was chunked and rate-limited, and reconciled to source (counts, sums, key coverage).
- Grain is documented per table; constraints exist or are asserted by tests; tests cover uniqueness, referential integrity, accepted values, freshness and volume, and they fail on seeded bad data.
- Migrations are additive first with a reversal or restore path, and destructive steps were separate and explicitly approved.
- A late and out-of-order policy is written and tested; event time and processing time are explicit in column names.
- Query plans for key access paths were read with realistic volume; each index and partition choice maps to a named query or retention need.
- Freshness and volume monitors, an owner, a runbook and lineage exist; alerts are on user-visible symptoms.
- A privacy review is recorded: fields classified, minimization applied, retention enforced, no personal data in logs, least-privilege access.
- Casts are explicit and fail loudly; timestamps carry UTC or zone semantics.
- The change was verified end to end on a representative sample, with evidence (counts, diffs, test results) shown, not just 'the job succeeded'.

## Shelf life
Stable: grain and constraints, immutable raw input, idempotent interval-scoped transforms, scoped exactly-once, expand-migrate-contract, contracts and ownership, privacy by design. Dated: tool defaults and versions, contract-standard versions, lakehouse and mesh evidence, regulatory details. No source gives universal numeric thresholds for when to partition, index or stream; do not invent them.