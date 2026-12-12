---
created: 2026-12-13
status: APPROVED
approved: true
worktree: false
type: Feature
iterations: 0
---
# Rate-limit the public API

## Goal
Clients get a 429 with a Retry-After header instead of overloading the server.
Done when:
- A client over the limit gets 429 and Retry-After.

## Context
Entry point `src/server.ts:12`. Tests run with `bun test`.

## Scope
- In: the limiter, its config and its docs.
- Out: auth.

## Approach
A token bucket per client key.

## Tasks

### Task 1: Token bucket
**Objective:** A token bucket that refills at a fixed rate.

**Files:**
- Create: `src/limit/bucket.ts`
- Test: `tests/limit/bucket.test.ts`

**Definition of Done:**
- The bucket refuses the 11th call in one second at 10 per second.
- Verify: `bun test tests/limit/bucket.test.ts`

- [x] Task 1 done

### Task 2: Config keys
**Objective:** `limit.rate` and `limit.burst` in the config.

**Files:**
- Modify: `src/config.ts`
- Test: `tests/config.test.ts`

**Definition of Done:**
- Both keys parse with defaults 10 and 20.
- Verify: `bun test tests/config.test.ts`

- [ ] Task 2 done

### Task 3: Middleware
**Objective:** The server answers 429 with Retry-After over the limit.

**Files:**
- Create: `src/limit/middleware.ts`
- Test: `tests/limit/middleware.test.ts`

**Definition of Done:**
- An 11th request in one second gets 429.
- Verify: `bun test tests/limit/middleware.test.ts`

- [ ] Task 3 done

### Task 4: Docs
**Objective:** The README explains the limit.

**Files:**
- Modify: `README.md`

**Definition of Done:**
- The README has a Rate limits section.
- Verify: `rg -n "Rate limits" README.md`

- [ ] Task 4 done

### Task 5: Wire the middleware
**Objective:** The server uses the middleware.

**Depends on:** Task 3

**Files:**
- Modify: `src/server.ts`

**Definition of Done:**
- `src/server.ts` mounts the middleware.
- Verify: `bun test tests/server.test.ts`

- [ ] Task 5 done

### Task 6: Changelog
**Objective:** A changelog line for the limit.

**Files:**
- Modify: `README.md`

**Definition of Done:**
- The README's changelog names the limit.
- Verify: `rg -n "rate limit" README.md`

- [ ] Task 6 done
