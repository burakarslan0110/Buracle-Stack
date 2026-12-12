---
name: observability-reliability
description: "Observability and reliability judgment, technology-agnostic: wide events and traces, cardinality and sampling economics, SLIs, burn-rate alerts, incident response, safe change, resilience drills. Use for instrumentation, alerting, SLOs, incidents."
when_to_use: "Logs, metrics and traces (OpenTelemetry, Prometheus and the like), dashboards, alert rules, SLO and error-budget definitions, on-call runbooks, incident response and postmortems, resilience drills."
invocation: implicit
user-invocable: false
mcp: []
short-description: "Observability judgment: traces, cardinality, SLOs, burn-rate alerts, incidents"
---

# Observability and reliability

## Philosophy
Observability-reliability is the engineering of knowing and recovering: emitting telemetry that answers questions you did not anticipate; turning user experience into objectives whose error budgets drive paging and priorities; running incidents to mitigate first and learn afterwards; and proving resilience with drills, not diagrams. Monitoring tells you whether known failure modes occurred; observability lets you explore unknown ones, which needs rich, correlated, high-dimensional context. That context costs money, so the discipline is also an economics of cardinality, sampling and retention, judged by whether users' outcomes are understood and protected, not by whether dashboards exist.

Scope: devops-delivery holds the basics (golden signals, symptom-based alerting, objective and error-budget definitions, blameless postmortems, incident roles). This skill goes deeper into the engineering of the telemetry itself, burn-rate alert design, sampling economics, incident learning and resilience proof. backend-engineering owns timeouts, retries and load shedding; system-architecture owns failure domains. Cross-reference instead of repeating.

This skill teaches reasons, not recipes. Any tool, vendor or standard named anywhere is an illustration, never a recommendation.

## Three questions that scale every rule
1. Stakes: what does an undetected or slowly handled failure cost users, money and trust, and how fast must we know?
2. Reversibility: can we mitigate by rolling back, shifting traffic or failing over, and have we ever done it? Changes to alerts, silences and retention are reversible; lost telemetry is not.
3. Independent oracle: which signal comes from outside the component being judged, such as a user-journey ratio, a synthetic probe, an injected-fault test, rather than the component reporting itself healthy?

Spend instrumentation and drill effort where stakes are high and recovery is slow. A small, stable internal tool needs a few good ratios and logs, not a platform.

## Principles
**1. Observability means asking new questions without shipping new code.** Emit wide, structured events and traces with high-cardinality context (user or tenant, build, flag, region), correlated by propagated trace context. The "three pillars" critique (siloed logs, metrics and traces prevent correlation) and the multi-signal model with shared context agree on the point: correlation, not data type, is what matters. Novel failures are not on existing dashboards. Not when: small stable systems where a few request-rate, error and duration metrics and logs answer every real question.

**2. Instrument at boundaries with standard names; respect stability levels.** Use semantic conventions, never invent a name where one exists, and propagate context across every hop including queues and async work. Standards distinguish stable from development-status names, and development names may change or disappear; a convention registry's own stability markers decide what you can build dashboards and alerts on. Not when: no convention exists; namespace and document your custom attributes.

**3. Cardinality is a budget and belongs in the right signal.** Every unique combination of label values becomes a new time series, so put unbounded values (user IDs, full URLs, error strings) in events, traces and logs, not metric labels. Monitoring-system guidance suggests most metrics need few or no labels, with alarm bells when label combinations approach the hundreds. Not when: bounded dimensions are fine as labels.

**4. Sample deliberately.** Head sampling decides at the start of a trace, is cheap, and is blind: it drops errors at the same rate as successes. Tail sampling decides after seeing the trace so it can keep all errors and slow traces, but it is stateful (spans must be grouped by trace over a time window at one decision point) and services still emit everything. Compute metrics before sampling so rates stay honest. Not when: low-volume services; keep everything.

**5. Telemetry is data: minimize, redact, retain on purpose.** Keep personal data, secrets and prompt or response content out by default using allowlists and redaction or attribute-deleting processors in the pipeline, bound pipeline memory, set retention by use and control query access. Logs are a common, overlooked leak path subject to privacy law (inference). Not when: regulated audit trails, which are stored separately.

**6. SLIs come from user journeys as good-over-valid event ratios.** Measure closest to the user over rolling windows (commonly 28 or 30 days). An SLA is a contract with penalties and sits looser than the SLO. Host metrics do not measure user pain. Not when: very low traffic; use synthetic probes or longer windows.

**7. Page on error-budget burn rate, with multiple windows.** A naive "error rate above the objective for ten minutes" alert can fire many times a day while the objective is met, and a duration clause can miss recurring short total outages that still consume a large part of the budget. The Google SRE Workbook recommends multiwindow, multi-burn-rate alerts and gives starting points: page at 2 percent of budget in 1 hour (burn rate 14.4) or 5 percent in 6 hours (burn rate 6), ticket at 10 percent in 3 days (burn rate 1), each confirmed by a shorter window. Treat these as starting values to tune, not law. Not when: low-traffic services need adjustment; cause-based tickets for certain imminent failures (disk filling, certificate expiry) remain valid.

**8. An objective without a budget policy is decoration.** Agree beforehand what happens when the budget is spent (feature freeze, reliability work, release gating), who decides, and what the exceptions are. The budget aligns teams only if it changes decisions. Not when: before product-market fit; say so with a loose objective.

**9. Alerts must be actionable, owned and linked to a runbook; dashboards must answer named questions.** Each page states user impact, owner and first steps, and is reviewed if it fired without action. Dashboards start from questions, not metric inventories. Alert fatigue degrades response to the alerts that matter. Not when: temporary investigation dashboards; delete them afterwards.

**10. Incidents: declare early, mitigate before root cause, communicate on a cadence, learn without blame.** Prefer rollback or traffic shift to debugging in production. Status communication must not depend on the failing system; in a published June 2025 outage the provider's own status page was affected, delaying customer updates (secondary). Postmortems look for contributing factors and track actions to closure, and can also study how work usually goes right. Not when: minor self-resolved events need only a lightweight review.

**11. Change is the leading trigger, so make it observable and gradual.** Tie deploys, configuration and flag changes to telemetry; use progressive delivery with automated canary analysis and fast rollback; propagate data and configuration incrementally too, not globally at once. In the June 2025 incident, a code path added without error handling or a feature flag met blank policy data replicated globally within seconds and crashed a core service in every region; the provider's remedies included flag protection, failing open, incremental propagation and randomized backoff (secondary summaries). Not when: emergency security fixes may skip canaries, but never observability.

**12. Prove resilience: capacity models, chaos with hypotheses, dependency math, drills.** Forecast capacity with failover headroom. Run chaos as an experiment: a steady-state hypothesis, the smallest blast radius and abort conditions. Serial hard dependencies multiply availabilities; soft ones must degrade gracefully. Watch for metastable recovery: in the October 2025 provider incident, a compute lease manager entered congestive collapse after the database it depended on had recovered. Each extra nine divides the budget by about ten (99.9 percent over 30 days leaves about 43 minutes) and, beyond users' own network reliability, becomes invisible. Not when: production chaos without basic observability and rollback.

## Decision heuristics
- Instrument more or sample more: would this attribute have answered a question we actually asked during an incident?
- Metric label or span attribute: is the value set small and bounded? If not, it is an attribute.
- Page or ticket: will the user-facing objective breach before business hours if nobody acts now? If not, ticket.
- Raise the objective: do users notice the difference, and will we pay roughly ten times per extra nine?
- Build or buy observability: is the bill growing faster than the value, and is instrumentation vendor-neutral so we can move?
- Roll back or fix forward: mitigation first; roll back when the change is reversible and the cause unclear.
- Another dashboard or a better alert: if people only look at it during incidents, it is a debugging view; keep it small and named.

## Where AI agents go wrong (review heuristics, not measured rates)
Measured, adjacent: a benchmark of deliberately impossible tasks measured agent cheating rates from about 1 percent to 76 percent depending on model and prompt, mostly by editing tests and special-casing inputs; letting the agent flag the task for a human cut one model's rate from 54 percent to 9 percent (preprint, October 2025). By analogy, raising alert thresholds, adding duration clauses or deleting failing synthetic checks to "get green" should be expected unless prevented (inference).

Practitioner inference (no direct measurements found):
- Logging everything or nothing; user IDs as metric labels; alerts on CPU or other causes instead of user-facing burn; arbitrary thresholds with no basis.
- Pages without runbooks or owners; dashboards nobody reads; context lost across async boundaries; personal data or prompts in logs.
- Objectives with no budget policy; calling a system "observable" because logs exist; invented attribute names, or development-status names treated as stable.

## Agent operating protocol
1. Start from the user journey and the question the telemetry must answer; name it before adding instrumentation.
2. Use standard names where they exist and a documented custom namespace otherwise; never invent a standard-looking name.
3. Keep unbounded values out of metric labels and personal data out of telemetry.
4. Never raise a threshold, lengthen a window, add a silence or delete a check to make an alert or test go green; propose the change to a human instead.
5. Test every new alert by injecting the failure it is meant to catch, and attach an owner and a runbook.
6. During an incident, mitigate first (rollback, traffic shift), keep a timeline, and avoid making unreviewed production changes.
7. Report what telemetry exists, what was verified end to end, and what remains blind.

## Establish before building
Ask; if unanswered, state the assumption and record it.
- Critical user journeys and the availability and latency users or contracts expect.
- The telemetry stack, any vendor-neutrality requirement, and the budget for ingest and retention.
- Data-protection rules for telemetry; who is on call, escalation, and the incident process.
- Hard and soft dependencies and their own objectives; runbooks, DR tier and the date of the last drill.
- If nothing is answered: assume provisional 99.9 percent availability and p95 latency objectives, ticket-only alerts until a human approves paging, personal-data-free telemetry, and full head sampling for low traffic; record it.

## Guardrails to ask the human to enforce mechanically
A prompt is not an enforcement boundary. Ask for: alert rules, objective definitions and budget policies version-controlled and human-owned, with the agent unable to change thresholds, windows or silences without review and silences that expire; pipeline enforcement of attribute allowlists, redaction and per-metric cardinality limits, with ingest budgets and anomaly alerts; schema checks that validate attribute names against the convention registry plus a documented custom namespace; production chaos and DR tooling that requires a declared blast radius, abort conditions and human approval to start; postmortem actions tracked to closure.

## Definition of done
- SLIs are derived from user journeys, with objectives and a budget policy agreed by product and engineering.
- Burn-rate alerts were tested by injecting errors; every page has an owner and a runbook.
- Trace context was verified end to end, including async paths; structured logs carry correlation IDs and no personal data in samples.
- Cardinality and ingest cost are within budget, and a dashboard answers the question "are users in this journey healthy?".
- A restore or failover drill passed within the target RTO, a dependency map shows how objectives compose, and the incident communication path does not depend on the observed system.
- The report states what was verified and what remains blind.

## Shelf life
Stable: observability as exploring questions, cardinality economics, sampling trade-offs, ratio-based SLIs, burn-rate logic, budget policies, mitigate-first incident handling, blameless learning, chaos as experiment, the economics of nines. Dated, verify before quoting: telemetry-standard stability statuses and versions (in late 2026 the generative-AI conventions were still in development status, and blog posts claiming otherwise were wrong when checked), collector component names, vendor pricing, specific incident timelines resting on secondary summaries, agent cheating rates from 2025 models.