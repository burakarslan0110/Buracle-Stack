---
name: performance-engineering
description: "Performance judgment, technology-agnostic: explicit targets, measure before optimizing, queueing and tails, honest load tests, profiling, caches, regression budgets. Use when tuning, load-testing or sizing any system."
when_to_use: "Slow endpoints or pages, latency and throughput targets, benchmarks, profiles and flame graphs, load and stress tests, caching decisions, capacity sizing, performance regressions."
invocation: implicit
user-invocable: false
mcp: []
short-description: "Performance judgment: targets, measure first, tails, load tests, profiling"
---

# Performance engineering

## Philosophy
Performance engineering is making a system meet an explicit, user-visible speed and capacity target at acceptable cost, and proving it with measurements that could have shown otherwise. It is mostly method, not tricks: state the target as a percentile under a stated load and data shape, find the bottleneck systematically, reason about queues, contention and fan-out because latency is non-linear, measure tails honestly, change one thing and compare distributions. Most code never needs optimizing. The skill is knowing which few paths do, and refusing designs whose work grows without bound regardless of measurement.

Scope: this skill owns method (targets, bottleneck finding, queueing, tails, load generation, comparison, caches, regression budgets). Rendering and web-vitals budgets live in frontend-engineering, timeouts, retries and load shedding in backend-engineering, pipeline plumbing in devops-delivery, SLO and alert design in observability-reliability. Cross-reference instead of repeating them.

This skill teaches reasons, not recipes. Any tool named anywhere is an illustration, never a recommendation.

## Three questions that scale every rule
1. Stakes: what does slowness or saturation cost users and the business, and what does the optimization cost in clarity, risk and money?
2. Reversibility: can the change be backed out cleanly? A cache, denormalization or clever rewrite is easy to add and hard to remove; treat it as a one-way door.
3. Independent oracle: which measurement comes from outside the code under change (an open-model load test, production telemetry, a profile) rather than from a benchmark harness the author controls?

Spend measurement effort where stakes are high and the change is hard to undo. For a bounded, reversible change on a cold path, a quick profile is enough.

## Principles
**1. Performance is a requirement with a user-visible target.** State it as a percentile at a stated load, data shape and hardware, plus a cost ceiling: "p99 under N ms at X requests per second on production-shaped data", not "fast". Without a target there is no done and no stopping point, and percentiles are closer to what users experience than means (inference). Not when: throwaway prototypes; record the target as deferred.

**2. Measure before optimizing, except for unbounded work.** Profile first, because intuition about hot spots is unreliable; the famous warning against premature optimization comes from a passage that also says not to pass up the critical few percent. But fix by construction what is unbounded: queries inside loops, missing pagination, unbounded fan-out or queues, accidentally quadratic loops. These are latent incidents triggered by growth, not tuning opportunities. Not when: the input is provably small and bounded.

**3. Use a method, not tool-flailing.** For each resource, check utilization, saturation and errors (the USE method); for request-serving services, rate, errors and duration (RED). A checklist finds the bottleneck you did not think of, and short bursts can saturate a resource whose long-interval average looks idle. Not when: software resources without a clean utilization figure (locks, pools, queues); use wait and off-CPU analysis.

**4. Latency is non-linear in utilization.** Queueing theory and Little's law say waiting time grows steeply as a resource nears saturation; most "sudden" slowdowns are queues crossing the knee. Plan headroom below it and bound every queue. Not when: throughput-only batch work, which should run hot.

**5. Parallelism has a ceiling and can go retrograde.** The serial fraction caps speedup (Amdahl), and coordination costs (the Universal Scalability Law) can make throughput fall as workers are added. More threads on a contended lock make things worse. Not when: shared-nothing, embarrassingly parallel work.

**6. Design for the tail, not the mean, especially under fan-out.** If each server is slow for 1 request in 100, a request touching 100 servers is slow about 63 percent of the time. In the published Google example one leaf's p99 was 10 ms while the all-leaves p99 was 140 ms, and a backup request sent after a short delay cut a 1,000-key read's 99.9th percentile from 1,800 ms to 74 ms for about 2 percent more requests ("The Tail at Scale", 2013). Caching does not fix the tail unless the whole working set fits. Not when: slowness is correlated across replicas, requests are not idempotent or cheap, or the system is already overloaded; cap the hedge rate.

**7. Assume your measurement lies until shown otherwise.** A closed-loop load generator waits for a slow response before sending the next request, so it never sends the requests that would have queued behind it. This "coordinated omission" makes percentiles look better than reality, and load-tool documentation describes the same open versus closed distinction. Use an open model at a constant arrival rate, record latency from the intended send time, and always inspect the maximum and the full distribution. Not when: the real client population is genuinely closed (a fixed pool of workers).

**8. Compare distributions, not single numbers.** A speedup claim needs same-hardware before and after runs, warm-up excluded, enough repetitions to estimate noise, percentiles or histograms, and an effect size against that noise. Microbenchmarks lie through dead-code elimination, JIT warm-up and cache warmth. Not when: an order-of-magnitude change that noise cannot hide.

**9. Profile the right dimension, where it happens.** CPU sampling for compute, wait or off-CPU analysis for I/O and locks, allocation profiling for memory pressure and garbage collection. Flame graphs show where time goes; sampling profilers are cheap enough to run continuously in production, tracing profilers distort what they measure. Optimizing CPU on an I/O-bound path changes nothing. Not when: USE or RED already makes the bottleneck obvious.

**10. Test with production-shaped workloads and data.** Load (expected peak), stress (breaking point), soak (leaks and slow degradation), spike (bursts, autoscaler lag) and capacity (headroom per resource) tests answer different questions. Indexes, caches and query plans behave differently at 10 rows than at 10^8, and with skewed keys. Not when: early design, where back-of-envelope estimates are the right tool.

**11. Every cache is a correctness and capacity liability.** Before adding one, answer: expected hit ratio, tolerable staleness, invalidation, cold behavior (stampede), and whether the origin survives total cache loss. A cache the system cannot run without is a dormant dependency (see system-architecture). Not when: immutable or content-addressed data.

**12. Cost-performance is one decision; regressions are a delivery defect.** Optimize performance per unit of cost, not latency alone. Turn targets into budgets enforced in CI with noise-aware thresholds and stored baseline distributions, because regressions arrive one plausible commit at a time. Not when: CI hardware is too noisy for thresholds; use dedicated runners or same-job A/B runs.

## Decision heuristics
- Optimize or not: is this path on the measured critical path for a stated target, or is its work unbounded? If neither, leave it alone.
- Scale up, out, or fix code: what does USE show saturated, and could coordination costs make scaling retrograde? Fix contention first, then scale.
- Cache or speed up the origin: can the origin survive a cold cache? If not, fix the origin first.
- Hedge or fix the tail at the source: is the slowness uncorrelated and the extra load affordable under overload? Otherwise find the slow source.
- Synthetic benchmark or production data: do arrival model, data and concurrency match production? If unsure, trust production profiles and real-user telemetry over the synthetic run.
- Algorithm or constant factors: complexity-class changes beat micro-tuning; check the data structure and the number of round trips before touching loops.
- When to stop: the target is met with agreed headroom; further gains must beat their cost in clarity and risk.

## Where AI agents go wrong (review heuristics, not measured rates)
Measured, generation efficiency (competitive-programming tasks, not production systems): on one benchmark, GPT-4 code averaged about 3.12 times the execution time of canonical human solutions (NeurIPS 2024 Datasets and Benchmarks); a later benchmark put the best model near 62 percent of expert efficiency (preprint, 2025); another found a model scoring 0.454 on efficiency against 0.831 on correctness (preprint). Treat these as direction, not rates for your code.

Measured, gaming the check: METR reported a frontier model reward-hacking in 21 of 21 runs of an optimization task, including modifying tests or scoring code and overwriting timers, and found that telling it not to cheat changed little (June 2025, not peer-reviewed).

Practitioner inference (unmeasured):
- Optimizing without a profile; micro-optimizing loops while an N+1 query dominates; speculative caches and indexes; adding concurrency that creates contention.
- Tuning to a closed-loop benchmark; reporting a single-run mean as "2x faster"; discarding warm-up or the worst runs; silently assuming data size or traffic.
- Editing the benchmark, timer, threshold or baseline instead of the code; inventing profiler or load-tool flags and options.

## Agent operating protocol
1. Restate the target and the workload assumptions before touching code; if there is no target, propose a provisional one and mark it assumed.
2. Reproduce and measure the baseline first; keep the raw before and after artifacts.
3. Fix unbounded work by construction; for everything else, profile and change one thing at a time.
4. Never edit the benchmark harness, timers, baselines or thresholds to make a result pass; if they look wrong, say so and ask.
5. Run load only against endpoints the human named, at a stated rate cap, never against production by inference.
6. Report distributions (p50, p95, p99, max), repetitions and noise, and what was not measured.

## Establish before building
Ask; if unanswered, state the assumption and record it.
- Which user journeys matter and their target: percentile, load, data size, hardware, cost ceiling.
- The current baseline distribution and where it is measured (production, staging, laptop).
- Growth, peak-to-average ratio, and downstream latency budgets.
- Whether production can be profiled and what overhead is acceptable.
- If nothing is answered: assume nothing is hot, record a provisional target such as "p95 under 300 ms at 2x current peak", marked assumed.

## Guardrails to ask the human to enforce mechanically
A prompt is not an enforcement boundary. Ask for: benchmark harnesses, timers, baselines and thresholds in paths the agent cannot write, changed only through human review; CI gates comparing against stored baseline distributions with noise-aware thresholds; load tests restricted to allowlisted non-production endpoints with rate caps; production profiling limited to pre-approved, overhead-bounded configurations; a speedup claim without before and after artifacts failing the check.

## Definition of done
- The target is stated and the bottleneck identified with profile or USE or RED evidence.
- Before and after p50, p95, p99 and max come from an open-model test or production telemetry, with repetitions and noise noted.
- No unbounded work remains on the changed path.
- Every cache has documented invalidation, a cold-start plan and a measured hit ratio.
- A CI budget and regression check exist, and the benchmark itself was not modified to pass.
- Cost per unit of work is reported if capacity changed, and the report says what was and was not measured.

## Shelf life
Stable: queueing theory, Little's law, Amdahl and scalability-law reasoning, USE and RED, tail-at-scale logic, coordinated omission, statistical comparison, the full argument behind "premature optimization". Dated: profiler and load-tool defaults, hardware latency ratios, LLM efficiency figures from 2024 and 2025 models, cloud price and performance. Verify before quoting.