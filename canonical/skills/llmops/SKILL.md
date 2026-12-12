---
name: llmops
description: "LLM application judgment, provider-agnostic: evals as spec, error analysis, simple workflows before agents, context, tools, injection containment, versioning, cost. Use when building or operating LLM apps and agents."
when_to_use: "Code that calls an LLM API or SDK, prompt templates and system prompts, RAG retrieval, tool or function definitions for a model, agent loops, eval sets and LLM judges, prompt injection, token cost, model and prompt versioning."
invocation: implicit
user-invocable: false
mcp: []
short-description: "LLM app judgment: evals as spec, context, tools, injection, cost"
---

# LLMOps

## Philosophy
An LLM is a probabilistic, rented, quietly changing component inside an otherwise ordinary software system, and the discipline is making that whole system measurably reliable anyway. Behavior is defined by data, prompts, context and tools rather than code alone, so the eval set is the specification and the trace is the debugger. Every unit of autonomy, context or machinery buys capability at the price of cost, latency and new failure surfaces, so each must be earned with measured gains. Demos are cheap and products are hard: the real work is failure analysis, containment of what the model can be talked into, and operations. Treat the model like an untrusted but useful junior contractor: bounded permissions, checked work, everything logged.

This skill teaches reasons, not recipes. Any provider, framework or product named anywhere is an illustration, never a recommendation. Principles marked STABLE held across several model generations and independent sources; items marked DATES are tied to current behavior and need re-verification.

## Three questions that scale every rule
1. Stakes: what is the worst realistic failure (money, safety, legal, reputation, a leaked secret), and which actions are irreversible?
2. Reversibility: can an action be undone, can a prompt or model change be rolled back in minutes, and can we replay a failing production case into the eval set?
3. Independent oracle: what grader outside the generating model (code check, expert-calibrated judge, human, real user outcome) says the output is right?

Spikes need only a few saved examples; anything customer-facing, tool-using or handling sensitive data gets the full discipline.

## Principles
**1. Evals are the spec; write them before or alongside the build. [STABLE]** Without them every change is a guess and regressions are invisible. Vibe-based evals and waiting until after launch are the typical mistakes; adopt eval-driven development. Twenty to fifty tasks drawn from real failures is a good start. Capability evals start at a low pass rate, regression evals sit near 100 percent, and mature capability evals graduate into regression; run them on every change and grow the set. With no users yet, generate synthetic inputs (not expected outputs) across features, scenarios and personas. An eval at 100 percent tracks regressions but gives no improvement signal, so add harder tasks.

**2. Error analysis on real traces is the core loop. [STABLE]** Read real logs, write free-form notes, build a failure taxonomy bottom-up, count, fix the largest and turn each into a test. Generic metrics (helpfulness, hallucination scores) give false confidence and scatter attention; criteria drift, so you cannot fully define them before reading outputs. At volume, sample and use a model to draft labels, but a human must still read.

**3. Simplest thing that works; earn complexity with measured gains. [STABLE]** Agentic systems trade latency and cost for performance, and errors compound. Frameworks hide prompts and responses, and incorrect assumptions about what is underneath are a common error. Maximize a single call or agent first; split only when prompts become heavily conditional or tools overlap. Not when: genuinely open-ended tasks with unpredictable step counts need agents, and frameworks earn their place for durable state, checkpointing and human approval pauses, provided you understand what they do underneath. Framework APIs date fast.

**4. Treat the model as a non-deterministic component: constrain, validate, bound, measure with repeated trials. [STABLE]** A task that passed once may fail next time. Measure 'any of k succeeds' for one-good-answer cases and 'all k succeed' for consistency-critical ones. Layer guardrails (structural constraints at generation, syntactic checks, semantic checks), use retries with stopping conditions such as maximum iterations, and prefer a deterministic check when one exists, because model-based validators add cost and their own errors.

**5. Context is a finite, curated resource: the smallest set of high-signal tokens. [STABLE principle; DATES numbers]** Recall degrades as the window grows, distractors compound the drop, and context has diminishing returns. For long horizons use compaction, structured notes and sub-agents with clean contexts. For retrieval, combine keyword and embedding search with contextual chunks and reranking, and evaluate retrieval separately from generation; context construction is the analog of feature engineering. Not when: a small knowledge base can go straight into the prompt; up-front retrieval is faster, just-in-time is more adaptive, and hybrid is often best. Test at the context lengths you will actually use.

**6. Tools are interfaces for a non-human reader; design them like UI. [STABLE]** More tools do not mean better outcomes: consolidate multi-step operations, namespace tools, return high-signal output (names, not opaque IDs), paginate and truncate with sensible defaults, write actionable errors, and describe tools explicitly as if for a new hire. If a human engineer cannot say which tool applies, neither can the agent. Make mistakes hard (require unambiguous parameters) and evaluate tools on realistic tasks with held-out sets. Offer a response-format switch rather than always-verbose output.

**7. Anything in context can instruct the model: contain blast radius by architecture, not by filtering. [STABLE]** The risky combination is private data access plus untrusted content plus external communication. We still do not know how to prevent injection reliably, and 95 percent is a failing grade. A published rule of thumb: in one session allow at most two of (untrusted input, sensitive data or systems, state change or external communication); otherwise require supervision. Enforce authorization in downstream systems rather than relying on the model. Not when: the rule supplements least privilege rather than replacing it and does not cover hallucination; read-only, no-private-data, no-egress apps carry lower risk.

**8. Humans gate irreversible or high-impact actions; oversight is designed and risk-tiered. [STABLE]** Rate each tool by reversibility and impact and escalate on failure thresholds and high-risk actions until reliability is proven. Over-reliance and automation bias are real risks. Blind confirmations defeat the design, so keep humans on irreversible boundaries and sample-review quality rather than approving every step. Risk frameworks exist and are being revised (DATES).

**9. Everything that shapes behavior is a versioned artifact; the model is rented and will be retired. [STABLE principle; DATES specifics]** Upstream changes alter application behavior without notice. Providers retire models on their own schedule and sometimes remove parameters, so do not assume sampling knobs or aliases are stable. Version prompts, tool schemas, the retrieval index and chunking, model identifier, parameters, judge prompts and eval sets; pin dated model identifiers in production; rerun the full suite on any change. Keep the provider seam thin, because heavy abstraction layers hide critical details.

**10. Trace every step; log with privacy controls. [STABLE]** Agents are non-deterministic even with identical prompts, so full tracing is what makes systematic diagnosis possible. Log configuration, queries, outputs and intermediate steps with IDs, and mine them for eval cases. Capture prompt and response content only where justified: content capture is opt-in in standard telemetry conventions (which are still in development, DATES), so redact, sample and set retention. Log cached and uncached input tokens separately.

**11. Cost and latency are first-class requirements, measured per successful task. [STABLE]** Agents use several times the tokens of chat and multi-agent systems many times more (single-vendor measurements, DATES), yet spend buys quality, so measure cost per successful task, not per token. Unbounded consumption is both a cost and a denial-of-service risk, so cap loops, tokens and rates, and centralize access control and cost management. Not when: high-value, low-volume work can justify heavy spend; optimize after a baseline with the strongest model.

**12. Design for failure, the user and feedback. [STABLE]** Users reject features because of product design as often as model quality. Set expectations, make dismissal easy, give attribution and capture feedback as data. Define fallbacks (retry, cheaper model, human, 'I do not know') and let judges return 'unknown'. Apply the same test as for any fallback: degraded paths must be exercised in normal operation, not only during outages. Disclaimers are not a substitute for fixing failures.

## Decision heuristics
- Prompting, retrieval or fine-tuning (escalate in that order, only when evals show the gap): first ask whether the failure is a knowledge gap or a behavior or format gap. A prompt plus a few diverse canonical examples fixes many behavior gaps. Retrieval when knowledge is large, changing, private or needs citations; skip it for small corpora. Fine-tune only with significant demonstration data, a stable target behavior and a cost, latency or data-control reason, and beware regressions elsewhere. The order is an inference consistent with simplicity-first advice.
- Workflow or autonomous agent: can you enumerate the steps in advance? Then a workflow. No, and there is environmental feedback to judge progress, and per-task value covers several times the tokens: an agent. Multi-agent only for heavily parallelizable, high-value tasks.
- Single call or multi-step: chain when the task decomposes cleanly and the accuracy gain justifies latency; route when categories are distinct (a cheap model for easy inputs); parallelize for speed or voting; orchestrator-workers when subtasks are unknown; evaluator-optimizer only with clear criteria and measurable improvement. Settle each with an A/B on your eval set.
- Model tier: baseline with the most capable model, then try smaller ones per step against thresholds; decide on cost per successful task.
- Cache or fresh: prefix and exact caching are low risk; semantic caching is risky (near-identical questions with different answers). Check traffic skew first and never cache consistency-sensitive or personalized data.
- Human-in-the-loop placement: at the action boundary (irreversible, financial or external-communication steps, and when retry or failure thresholds trip). Can it be undone? Who is harmed? How soon is it noticed?
- Grader choice: code-based first (fast, objective, brittle to valid variation); a model judge for subjective criteria (flexible, non-deterministic, needs calibration); humans as gold standard. Judge practice: one principal domain expert, binary pass or fail plus critiques, iterate against expert labels, report true-positive and true-negative rates because raw agreement misleads when failures are rare. Known biases are position and verbosity; do not use the same model as judge and candidate. Grade outcomes, not paths.
- LLMOps versus classical MLOps: shared versioning, gating, monitoring and governance. Differences: the artifact is the whole prompt, context, tool and configuration bundle; most teams consume third-party APIs; outputs are open-ended so ground truth is scarce; security is first-order; the vendor can retire your model.

## Where AI agents go wrong (review heuristics, not measured rates)
Mostly practitioner judgment about typical coding-agent errors in this field.
- Process: building before defining evals; judging by eyeballing a few outputs; no regression suite so a prompt edit that fixes one case silently breaks others; one-sided eval sets that create one-sided optimization; generic off-the-shelf metrics as the dashboard; skipping error analysis; trusting an uncalibrated judge; overfitting to the eval set; treating the demo as near-finished.
- Architecture: a multi-agent framework where a prompt chain or single call suffices; adopting an abstraction before reading what it sends to the model; prompts as untracked inline strings; model identifier and tool schemas hard-wired in scattered call sites; a floating alias in production; unbounded loops with no iteration, token, cost or time cap; regex-parsed JSON instead of schema-constrained output with validation and bounded repair.
- Context and retrieval: stuffing context because it fits; ignoring context rot, distractors and ordering; fixed-size chunks that lose context, embeddings only, no reranking, no freshness handling, no citations; never compacting stale tool outputs.
- Tools: many overlapping tools with vague descriptions; thin wrappers over every API endpoint; huge unpaginated outputs; opaque errors; ambiguous parameter names; non-idempotent write tools without approval.
- Security: ignoring indirect prompt injection from retrieved, tool or web content; one agent holding private data, reading untrusted content and sending outbound requests; relying on 'ignore malicious instructions' in the system prompt or on a classifier alone; the model deciding authorization; model output rendered into markup, queries or shell without validation; secrets in prompts; plaintext personal data in logs.
- Operations: no cost or latency budget, no per-request cost visibility, no rate-limit, backoff or fallback strategy, no tracing, silent provider upgrades, no deprecation tracking, no rollback path, no user feedback channel.

## Establish before building
Ask; if unanswered, state the assumption, choose the reversible option and record it.
1. Task and success: what exact job, for whom; what a correct and a bad output look like; who is the domain expert whose judgment defines 'good'; is there existing data or real failures to seed evals?
2. Error cost: the worst realistic failure, which actions are irreversible, and what accuracy or consistency threshold blocks release.
3. Data sensitivity: personal or confidential data, whether it may leave the boundary, retention, regional and compliance constraints, what may be logged.
4. Untrusted input: does any content come from outside the trust boundary (web, email, uploads, retrieved documents), and what can the system do externally?
5. Budgets: latency target (interactive versus batch), cost per request or monthly ceiling, volume and growth, rate-limit exposure.
6. Review and ownership: who reviews outputs, in what interface, how fast; who owns evals, prompts and incident response?
7. Failure behavior: what happens on timeout, refusal, low confidence, provider outage or model retirement; is 'no answer' acceptable; is there a human handoff?
8. Knowledge: size, change rate, structure and access control of the source corpus; required or forbidden providers, region, existing observability and delivery stack.

## Guardrails to ask the human to enforce mechanically
A prompt is not an enforcement boundary. Ask for: eval suites and graders in a location the agent cannot edit, run automatically on every prompt, model, retrieval or tool change; permissions and authorization enforced in downstream systems; no production secrets and no outbound network in the agent environment by default; human approval on irreversible and external actions; hard caps on iterations, tokens, cost and time; pinned model identifiers with a documented migration procedure.

## Definition of done
- An eval set exists, sourced from real or realistically synthetic inputs, with labeled expected behavior, balanced positive and negative cases, a per-category breakdown, baseline numbers and explicit pass thresholds, run in CI on every prompt, model, retrieval or tool change. Model judges are validated against expert labels (true-positive and true-negative rates reported), and a human spot-check cadence is defined.
- Repeated-trial results are reported (not one run) where consistency matters.
- Traces cover every model call, retrieval, tool call and decision with IDs, token counts and latency; the content-capture policy and redaction are verified; a failing production case can be replayed into the eval set within minutes.
- Cost per request and per successful task and p50 and p95 latency are known and within budget; loops are capped; rate-limit and retry or backoff behavior is tested.
- Guardrails are tested adversarially (direct and indirect injection, exfiltration attempts, tool misuse); the three-capability analysis is written down; permissions are least-privilege and enforced outside the model; irreversible actions require approval; output is validated before downstream use.
- Fallback and degradation behaviors are defined and exercised (provider timeout, empty retrieval, refusal, over-length input).
- Prompts, tool schemas, pinned model identifiers, parameters, retrieval configuration and eval data are versioned and reviewable, with a documented model-migration procedure (rerun the suite, compare, canary).
- A user feedback channel is wired to the trace store; intended use, known limits and the incident process are documented.

## Shelf life
Stable: eval-first, error analysis, simplicity, tools as interfaces, least privilege and the three-capability reasoning, human gates on irreversible actions, tracing, cost budgets. Likely to date: context-window and context-rot numbers, caching, structured-output and sampling-parameter APIs, model lifetimes and deprecation windows, telemetry conventions in development, judge-platform features, agent-framework APIs, token-multiple figures and risk-framework editions. Several vendor numbers are single-vendor measurements: illustrations, not constants.