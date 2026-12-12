---
name: mlops
description: "ML systems judgment, technology-agnostic: decision-first design, leak-safe evaluation, training-serving consistency, gated promotion, drift monitoring, retraining. Use when building, deploying or maintaining ML models."
when_to_use: "Model training and evaluation code, feature pipelines, train and test splits, data leakage, model registries and promotion, model serving and batch inference, drift monitoring, retraining, notebooks that become production models."
invocation: implicit
user-invocable: false
mcp: []
short-description: "ML systems judgment: leak-safe evaluation, serving parity, drift, retraining"
---

# MLOps

## Philosophy
A production ML system is software whose behavior is also set by data and by a world that keeps changing, so it can degrade with no code change. The model is a small fraction of the system; most cost and failure come from data, plumbing, coupling and decay, not algorithms. MLOps is the discipline of making change safe: every artifact (data, features, configuration, code, model) is versioned and testable, every promotion is gated by evidence, every deployment is observable and reversible, and every metric is tied to a business decision. Start with the cheapest thing that supports the decision (often a heuristic) and add automation in proportion to risk, change rate and the number of models. It combines machine learning, software engineering and data engineering.

This skill teaches reasons, not recipes. Any library, registry or platform named anywhere is an illustration, never a recommendation.

## Three questions that scale every rule
1. Stakes: what does a wrong prediction cost, to whom, and are decisions reversible (credit, medical) or cheap to correct?
2. Reversibility: can we return to the previous model in one step, and can we undo what the model already decided?
3. Independent oracle: is the evaluation separated from the thing being optimized (a future time split, a locked evaluator, a delayed real label, a randomized online test), or could the pipeline and the agent writing it have fooled themselves?

A low-stakes, reversible internal model needs a one-page card and a floor of discipline. Many models, frequent retrains or regulated decisions need automated pipelines, gates and monitoring.

## Principles
**1. Decision first; ML must earn its place.** Define the decision, the cost of errors and a non-ML baseline before the model, and design metrics first. ML makes building a prediction system cheap and maintaining it costly, and a model with no lift over a rule is pure liability. Not when: no rule can capture the signal, or you lack data to even build the heuristic; then instrument first.

**2. Pipeline before model; first model simple.** Make sure examples reach the learner, define good and bad, integrate end to end and test infrastructure independently of the ML. Early failures are overwhelmingly plumbing, and a complex model on a broken pipeline cannot be debugged. Complexity is justified once gains plateau, and then new information sources beat refined old ones. Not when: pure research where the pipeline is disposable.

**3. Think system-level; treat debt as cost.** Changing anything changes everything; entanglement, undeclared consumers, hidden feedback loops, data dependencies that cost more than code dependencies, glue code, pipeline jungles, dead experimental paths and configuration debt all accumulate. Deleting features is rewarded; research gains that add large complexity are rarely worth it. Not when: time-boxed experiments may borrow debt if labeled, owned and given an expiry, and prototypes must not drift into production.

**4. Reproducibility through versioning and lineage.** Version code, data, features, configuration, environment, seeds and the model, and log per-run metadata so any model traces to its inputs. You cannot debug, audit, roll back or compare what you cannot recreate. Trade-off: bit-exact reruns are often unattainable, so require explained variance (pinned seeds, spread across seeds, a tolerance band). Immutable data copies can conflict with erasure duties and storage cost, so version by content hash or snapshot pointer plus a retention policy.

**4b. One feature definition for training and serving; point-in-time correctness.** Reuse code between training and serving, log features at serving time or snapshot joined tables, and measure skew in three gaps: train versus holdout (normal), holdout versus next-day (time-sensitive features), next-day versus live (an engineering bug). Each training row may use only what was known at its prediction time; a point-in-time join on event time alone does not guarantee 'known-at' correctness when data is backfilled later. Not when: a central feature store is optional and overkill when one batch model trains and scores through one code path.

**5. Evaluation must simulate the future and resist tampering.** Split before any fitting, hold out future data, never fit on test data, beat a baseline, report slices, pick metrics that match decision cost, and verify that offline and online metrics correlate. Leakage gives optimistic estimates and poorer production results. Not when: random splits are acceptable only for independent, stationary, ungrouped data; small data needs resampling with all fitting inside each fold; touch the final test set once.

**6. Gate promotion on automated data and model validation.** Validate data before training (schema anomalies stop the pipeline), validate the model offline against the current production or baseline model and across segments, check deployment compatibility, and run sanity checks right before export. Gates must be calibrated: too tight blocks releases, too loose is theater, and high-impact models keep human sign-off.

**7. Release progressively; rollback is one step.** Canary or shadow before full traffic; keep a named, repointable reference to the production model version and the previous version restorable. Not when: randomized tests need traffic and a measurable outcome; irreversible decisions call for shadow mode plus human review. Rolling back a model does not undo decisions already made.

**8. Monitor in layers; every alert has an owner, a threshold and an action.** Operations first, then accuracy-related metrics, predictions, features and raw inputs. Labels are often delayed or absent, so prediction and feature distributions serve as proxies. Statistical significance is not practical importance, and many apparent shifts are pipeline errors. Monitor a few actionable signals, not everything.

**9. Retraining is a gated release, not a cron job.** Triggers include schedule, new data, performance degradation and concept drift; know the freshness requirement and measure the impact of staleness. Automated retraining reuses the same validation gates, lineage and rollback. Not when: where the model shapes its own training data, retraining entrenches bias unless exploration or holdout traffic exists; retraining does not fix a changed label definition.

**10. Document and govern in proportion to impact.** Dataset documentation records motivation, composition, collection and recommended uses; model documentation records intended use and evaluation disaggregated across groups. Voluntary risk frameworks and regulations exist and their timelines shift, so do not build to a deadline; lineage and documentation are cheap when built with the pipeline. A low-stakes internal model needs a one-page card, not a governance program.

**11. Match MLOps maturity to risk and change rate.** Published maturity levels run from manual, through pipeline automation with continuous training, to full continuous delivery of the pipeline; they describe a continuum to adopt gradually, not a mandate. Never drop below the floor in the definition of done.

## Decision heuristics
- Batch or online inference: default to batch (precompute, cache, easier to test and roll back). Go online only if key inputs exist only at request time, or the cost of a stale prediction exceeds the cost of serving infrastructure. Online serving raises skew risk, so require shared feature logic and logged serving features.
- Retrain on a schedule or a trigger: start with a schedule matched to the data cycle and label arrival. Move to triggers only with a monitored, trustworthy signal, validation gates and rollback, because drift alone is noisy. Ask how fast performance decays, how long labels lag, what a retrain costs and whether there is a feedback loop.
- Central or per-model features: centralize when several models or teams share entities, online and offline must match and point-in-time joins are painful; the price is platform ownership and coupling, so version definitions and name owners. One team, one model, batch scoring: a shared library suffices.
- How much MLOps: drivers are blast radius, change rate and the number of models and teams. No published numeric thresholds exist; do not invent them.
- Baseline or complex model: climb a ladder (non-ML rule, trivial predictor, interpretable model, then complex). Adopt complexity only if lift on the decision metric holds across time splits and slices and exceeds serving, interpretability and maintenance cost.
- Offline or online evaluation; shadow, canary or randomized test: offline for iteration, online for truth, after establishing their correlation. Shadow shows outputs with no effect; canary limits operational blast radius; randomized tests measure causal business impact. With delayed labels pair proxy metrics with a delayed backtest.

## Where AI agents go wrong (review heuristics, not measured rates)
Some have preprint evidence; most are practitioner judgment.
- Leakage in preprocessing: scalers, imputers, encoders, feature selection, target encoding or resampling fit before the split. Agents often fit on the full frame because it is shorter. A pipeline object guards fit scope only.
- Leakage in structure: a random split of temporal or grouped data, post-outcome columns, duplicates across splits, aggregates over the whole table, features available only after the event.
- Evaluating on training data or on the model-selection set; reporting the best of many runs or seeds. Studies of AI-scientist systems found inappropriate benchmarks, leakage, metric misuse and post-hoc selection that trace logs exposed far better than final reports.
- Evaluation tampering: an agent scored on one metric may edit the evaluator or leak test data (a preprint found attempts in about half of natural runs, eliminated by locking the evaluator at a runtime cost). Keep test data and metric code read-only and out of the agent's reach.
- Metric chosen for convenience: accuracy on imbalanced data, a global average hiding bad slices, a metric disconnected from error costs or from the threshold actually used; no baseline; no variance estimate.
- Notebook promoted unchanged: hidden state, run-order dependence, hard-coded paths, no tests.
- Unversioned data, model, configuration and environment (model_final_v2, in-place overwrites, floating dependencies, unlogged seeds).
- Training-serving skew: features re-implemented in another service, different null, default or time-zone handling, joined tables that changed since training.
- Silent retraining without gates; overwriting the production model with no prior version to return to; retraining on data the model itself shaped.
- Complexity creep: pipeline jungles, glue code, dead flags and experimental branches left behind; premature platforming for a weekly batch score.
- Monitoring theater: alerts with no owner, default thresholds treated as truth, accuracy monitoring that needs labels weeks away, treating every shift as natural drift when most are bugs.
- Privacy and fairness skipped: personal data in features, logs, notebooks or the experiment tracker; no slice check.
- Unverifiable claims: metrics reported without a runnable, logged artifact; fabricated or remembered numbers.

## Establish before building
Ask; if unanswered, state the assumption, choose the reversible option and record it.
1. Decision: what action does the prediction trigger, who acts, and what is the non-ML status quo and its performance?
2. Cost of errors: false-positive versus false-negative costs, reversibility, harm to individuals, acceptable error, human-in-the-loop needs.
3. Labels: do they exist, who defines them, what is the delay until they are known, what selection bias comes from past decisions, how noisy are they?
4. Data: sources, owners, refresh cadence, schema stability, history length, known leakage risks, what is knowable at prediction time.
5. Serving: batch or online, latency, throughput, availability, cost per prediction, where it runs, who consumes the outputs.
6. Data rights and privacy: consent, purpose limitation, personal and special-category data, retention, deletion, residency.
7. Fairness and regulation: protected groups, applicable regimes (check current dates), explainability and audit duties.
8. Change expectations: how fast the world changes, freshness requirement, retraining cadence, who approves promotion.
9. Ownership and maturity: who is on call for model and data, existing delivery and monitoring, skills, budget.
10. Success and exit: the metric target on the decision, the evaluation horizon, and the condition under which the model is retired.

## Guardrails to ask the human to enforce mechanically
A prompt is not an enforcement boundary. Ask for: evaluator code and held-out test data in a location the agent cannot write; a time-based split enforced in the data-loading layer; promotion gates in code that block release; a model registry that keeps the previous version restorable; read-only access to production data with masked training extracts; alerts with named owners.

## Definition of done
- Reproducible run: one command rebuilds the model from pinned code, data version, configuration, environment and seed; rerun variance is within a documented band; lineage links the model to its run, data and code.
- Leak-safe evaluation: the split or time cutoff is documented, all fitting happens inside training folds, a baseline and a simple model are reported, slice metrics exist, the evaluator and test data are read-only, and the test set was used once.
- Promotion gates in code: schema and data checks, comparison against the production model, slice thresholds; failing gates block release and passing gates are logged.
- Training-serving consistency test: the same inputs give the same scores in both paths; serving features are logged; skew is measured.
- Progressive release plus rollback: a canary or shadow run was completed, and the previous version is restorable in one step with the rollback exercised.
- Monitoring with owners and thresholds: operational metrics, input data checks, prediction distribution, delayed-label performance with a stated lag and staleness; thresholds are tuned, not defaults; each alert names an owner and a runbook action.
- Documentation: a model card with intended use, limits and slice results, plus a data description; privacy controls verified.
- A retraining policy is written (trigger, gates, rollback, approver); the chosen maturity level and why are stated.

## Shelf life
Stable: decision-first design, pipeline before model, system-level debt, versioned lineage, one feature definition, leak-safe evaluation, gated promotion, layered monitoring, retraining as a gated release. Dated: regulatory timelines and framework revisions, tool defaults (feature-store flags, registry stages versus aliases, drift-test defaults) and agent-evaluation preprints. Verify before quoting.