---
name: frontend-engineering
description: "Frontend judgment, technology-agnostic: semantics, accessibility, field-measured performance, state ownership, all UI states, client security. Use when building or changing UI, components, pages or client logic."
when_to_use: "UI components, pages, layouts, styles, forms, client-side state and routing, accessibility (semantics, keyboard, focus, ARIA), Core Web Vitals, loading, empty and error states, client-side security (XSS, CSP, tokens in the browser)."
invocation: implicit
user-invocable: false
mcp: []
short-description: "Frontend judgment: semantics, accessibility, UI states, client performance"
---

# Frontend engineering

## Philosophy
Frontend work builds the part of a system that runs on devices, networks, browsers and bodies you do not control, for people you cannot observe. Its job is to turn state into an interface that is usable, accessible and fast under uncertainty. The platform (semantic markup, native controls, URLs, caching) already encodes decades of solved problems, so good work reuses it and adds the least custom machinery that meets the need. Quality is what real users experience (keyboard, screen reader, slow phone, bad network, another language), not what compiles or looks right in the developer's demo. Every byte of script, piece of state and abstraction is a liability that must justify itself.

This skill teaches reasons, not recipes. Any framework or tool named anywhere is an illustration, never a recommendation.

## Three questions that scale every rule
1. Stakes: who is harmed if this breaks (a blocked user, a lost payment, a legal exposure)?
2. Reversibility: can the user undo it, and can we roll it back cheaply?
3. Independent oracle: what real-use evidence (keyboard-only walkthrough, throttled device, field data, assistive technology) could prove this wrong, as opposed to how it looks in my preview?

Internal tools on known hardware relax load budgets but never keyboard access or correctness. Throwaway prototypes may skip i18n, but should not skip semantics.

## Principles
**1. Semantics and platform first; ARIA last.** Native elements ship role, keyboard behavior, focus, state and form participation. A role is a promise that you also wrote the keyboard behavior. Use a custom widget only when no native element exists (tabs, combobox, tree); then implement the full documented pattern or a vetted primitive and test by keyboard and screen reader. Check browser support before relying on a platform feature.

**2. Accessibility is a baseline quality attribute, not a feature.** Content must be perceivable, operable, understandable and robust. Core checks: everything works by keyboard, text contrast is sufficient, focus is visible and never obscured, pointer targets are large enough, drag has an alternative, authentication does not depend on memory puzzles. Treat AA conformance as the floor; follow the newest published success criteria even where a regulation cites an older version. Automated checks are necessary but insufficient: label meaning, focus logic and live-region timing need manual checks. Large annual scans find most pages with detectable failures, mostly missing semantics.

**3. Performance is user experience, judged on field data.** Measure loading, responsiveness and visual stability on real users at a high percentile, split by device class; lab runs under throttled CPU and network are proxies only. Responsiveness suffers from long main-thread tasks, large DOMs and forced layout; layout shift comes from unsized media, font swaps and late-injected content, so reserve space. Set budgets (bytes, key timings) and enforce them in CI. Thresholds and which metric is current change over time, so look them up. Not when: micro-optimizing before measuring.

**4. Ship less; choose rendering by content volatility and interactivity.** Server or static rendering gives fast first paint and little script; client rendering lets script grow with the app and hurts responsiveness; hydrating a whole page pays for the page twice. Send minimal JavaScript and make only the interactive parts interactive. Dependencies add bytes, parse cost, supply-chain and upgrade burden. Not when: authenticated, highly interactive tools with no SEO need and capable devices can justify client rendering.

**5. State is minimal, classified, single-owner, derived not synchronized.** Classes: server state (remote, async, goes stale, so treat it as a cache with a freshness policy), UI state, URL state (anything shareable, back-button-safe or refresh-safe), form or draft state, and derived data (compute it, never store it). Single source of truth means each fact has one owner, not that all state lives in one place. Effects are for synchronizing with external systems, never for deriving values. Not when: an unsaved draft legitimately copies server data, and a shared store is warranted when many distant consumers need the same client state.

**6. Every async surface has every state.** Loading, empty (first use versus no results versus filtered out), error (plain language, retryable), partial failure, stale or refreshing, disabled or denied, offline, success. Sample data hides long, missing and delayed content; validation errors can show visually yet go unannounced. Not when: static content, or near-instant operations where flashing an indicator hurts.

**7. Optimism, offline and degradation are explicit decisions.** Optimistic updates show the expected result, reconcile with the server, roll back and explain on failure, and keep user input on error. Make writes idempotent so double-submits and retries are safe. Progressive enhancement means essential content works for as many clients as possible; feature-detect, do not sniff browsers. Not when: payments, bookings, deletes and permission changes, where the server decides and the UI shows pending then confirms. Offline-first is costly; adopt it only when the use case demands it.

**8. Composition over configuration; tokens; abstractions are earned.** Small components with slots and a narrow controlled interface stay flexible; configuration-heavy components accumulate boolean flags. Design decisions (color, space, type, motion) live in semantic tokens. Wait for a second or third real use with the same reason to change before abstracting; a wrong abstraction costs more than duplication.

**9. The client is hostile territory, and server data is untrusted input.** Encode output for its context; framework auto-escaping is the default and the escape hatches (raw-HTML sinks) are where injection lives. Sanitize with a maintained library if HTML must render, and validate URL schemes. A content security policy is defense in depth, introduced in report-only mode first. Keep session secrets out of script-readable storage. Client-side validation is UX, and hiding a button is not authorization.

**10. Test what users can observe.** Tests coupled to implementation details fail on refactors and pass while the feature is broken. Query by role, label and text before test IDs, and treat inability to query by role as a possible accessibility defect. Cover keyboard, validation, loading, empty and failure paths. Layout, focus visibility and real rendering need a real browser; simulated DOMs cannot verify them.

**11. Design for variance.** Viewports, input modes, zoom, motion and color-scheme preferences vary. Prefer intrinsic, content-driven layout over device-model breakpoints, honor reduced-motion and color-scheme preferences, and plan for text expansion and logical (start/end) properties. Internationalize early (no string concatenation, text separated from code, locale-aware formats), because retrofitting is far costlier.

**12. Restraint: the smallest change that meets the need, in the codebase's idiom.** Reuse existing components, tokens and conventions. Prefer platform primitives (native dialogs, popovers, inert, built-in validation) because they remove whole bug classes. Not when: the existing pattern is itself inaccessible or insecure; then fix it at the primitive and tell the user.

## Decision heuristics
- Rendering: same for everyone with known URLs, static. Personalized but needed at first paint or for search, server-rendered and streamed if parts are slow. Behind a login and interaction-dense, client rendering is acceptable. Default: ship HTML, add interactivity where needed.
- Native or custom widget: if a native element matches the semantics, use it and restyle it. If custom, follow the documented pattern or a vetted primitive and test by keyboard and screen reader.
- Where state lives: can it be computed? Derive. Remote-owned? Server-state cache. Should it survive refresh, sharing or back? URL. Who else reads it? Lowest common owner. Only then a global store.
- Optimistic or pessimistic: reversible, low failure rate, rarely differs from the server result, optimistic with rollback. Irreversible, money, permissions or server-computed, pending then confirm.
- Loading display: known layout and moderate wait, skeleton (also prevents layout shift). Short unknown wait, delayed inline indicator. Known progress, determinate indicator. Keep prior content while refreshing.
- Eager or lazy: never lazy-load the main content element or interaction-critical code; lazy-load below-the-fold media and rarely used heavy features.
- New dependency: check the platform first; weigh bytes, maintenance, accessibility record, security history; compare with a short native implementation; record the reason.
- Validation: both sides; client for speed and guidance, server for truth.
- Test level: logic as unit tests, component behavior as user-level tests, a few critical journeys end to end in a real browser, and each bug fixed with a test at the cheapest level that would have caught it.

## Where AI agents go wrong (review heuristics, not measured rates)
Mostly practitioner observation, not controlled studies; treat as things to look for in review.
- Div soup and clickable non-controls: handlers on generic elements, unlabeled icon buttons, modals without focus trap, Escape handling or focus return, missing landmarks and headings.
- Hand-rolling what the platform provides: overlays, scroll locks, dismissal, focus management, custom sanitizers; ignoring reduced motion and color-scheme hooks.
- 'Looks done' is not 'works': polished output lowers reviewer scrutiny. Ask for a keyboard-only walkthrough and slow-network and error-state evidence.
- Effect-driven synchronization and duplicated state; data components with only a success branch.
- Weakening checks: disabling lint or accessibility rules, hiding elements from assistive technology to silence a scanner, type-escape casts, updating snapshots blindly, raising timeouts, loosening budgets.
- Hallucinated or unsupported APIs: nonexistent props or methods, features outside the target browser set.
- Over-engineering: generic wrappers, config-driven components, global stores or dependencies for a single use; memoizing everything.
- Unsafe sinks and token storage: raw HTML injection of server text, unvalidated link URLs, session tokens in web storage.
- Implementation-coupled tests, and magic values (hard-coded colors, strings, pixel widths, physical left/right).

## Establish before building
Ask; if unanswered, state the assumption, choose the reversible option and record it.
- Audience and tasks: who, how often, assistive-technology users, stakes (consumer, internal, regulated).
- Devices and inputs: low-end mobile share, touch versus keyboard versus pointer, zoom needs.
- Network and offline: typical latency, flakiness, offline requirement.
- Accessibility: target conformance level, legal regime, existing audits.
- Search and sharing: indexable pages, link previews, deep-linkable states (these decide rendering and URL state).
- Languages now and later, right-to-left needs, locale formats.
- Support matrix, existing design system, tokens, conventions, lint and test setup, performance budgets, field-metric analytics.
- Auth model, content security constraints, third-party scripts, user-generated content.

## Guardrails to ask the human to enforce mechanically
A prompt is not an enforcement boundary. Ask for: accessibility and lint rules that fail CI and cannot be suppressed without review; performance budgets in CI; tests and snapshots treated as read-only unless a requirement changed; a content security policy in report-only mode; dependency review for every new package.

## Definition of done
- Keyboard: the task completes by keyboard alone with logical order, visible unobscured focus, no traps, Escape and focus return for overlays.
- Every control has a name, role and state; errors and status changes are announced; automated accessibility checks pass without suppressions.
- Key timings checked under throttled CPU and network; no unsized media; bundle within budget; a plan to monitor field data.
- All states demonstrated: loading, empty, error, partial, slow, offline, long or odd content, double-submit, rollback.
- State audit: no stored derived values, no effect that only syncs state, one owner per fact, shareable state in the URL.
- Security: no raw-HTML sinks of untrusted data, URLs validated, no session secrets in script-readable storage.
- Narrow and wide viewports, 200% zoom, long strings, another locale if in scope, reduced motion and light/dark.
- Tests assert user-visible behavior and fail when the feature is broken; no check was weakened; platform APIs verified against docs and the support matrix; no unjustified new dependency.
- The report states what was verified, what was not, and known limits.

## Shelf life
Stable: semantics first, accessibility as baseline, field-measured performance, shipping less, state ownership, all-states design, observable-behavior testing. Dated: performance thresholds and the current metric set, conformance versions and regulatory dates, browser-feature baselines. Look these up before quoting.