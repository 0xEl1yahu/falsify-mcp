# Falsify REST API v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let local clients discover the rubric, plan research and score supplied evidence using JSON.

**Architecture:** Dispatch three exact paths inside the loopback listener. Share strict Zod inputs with MCP, translate dimension IDs at the REST boundary and delegate scoring to the current core.

**Tech Stack:** Node.js 22.18+, TypeScript, node:http, Zod 4, node:test and the installed MCP SDK.

**Spec:** [REST API v1 design and curl examples](../specs/2026-12-30-falsify-rest-api-design.md)

## Global Constraints

- Use Node 22.18+, native ESM, explicit `.ts` imports, erasable TypeScript and existing dependencies.
- Keep stdio, `POST /mcp`, loopback binding, Host and Origin checks, the port override and the existing MCP contract.
- Use the exact paths, IDs, null semantics, input limits, HTTP codes and 1,000,000-byte POST limit in the design.
- Keep all tests offline with injected category readers or synthetic excerpts. Use the existing scoring and category functions.
- Scaffolding mode applies throughout. You write each edit. The reviewer explains the goal, reviews the diff and offers a hint when needed. You decide when to commit.

## Review Focus

**Rate-limit review (Task 5b)** — Verify that a burst stops before body parsing and that local 429 and upstream throttling produce different responses. [Start the fill-in exercise here](2026-12-30-falsify-rate-limit-exercise.md).

1. A valid framework request carrying an Origin must still receive 403. Task 1.
2. Valid public IDs must survive the round trip through label-based weights and omissions. Task 5.
3. Chunked UTF-8 can exceed the byte limit while the character count looks safe. Task 3.
4. A matching URL with unusable percentages yields partial guidance. A mismatched URL fails before lookup. Task 4.
5. Zero cost and level zero must survive when a separate answer is null. Task 5.

---

## Start on this branch

Choose either independent exercise. The two commands below each run one intentionally failing test plus prompts for later tests. The first HTTP call needs only loopback. The counter uses a simulated clock.

| Start with | Edit | Focused command | First failure |
| --- | --- | --- | --- |
| [Quota lab](2026-12-30-falsify-rate-limit-exercise.md) | [Counter blanks A–G](../../../src/rest/rate-limit.ts) | `node --test tests/scaffold/rest-rate-limit.test.ts` | Fill in A |
| Task 1 | [HTTP listener](../../../src/server.ts) | `node --test tests/scaffold/rest-http.test.ts` | GET returns 404, expected 200 |

The project typechecks both exercises. The default test glob only runs `tests/unit`, `tests/integration`, `tests/api` and `tests/eval`. When each exercise passes, promote `tests/scaffold/rest-http.test.ts` to `tests/api/rest-http.test.ts` and `tests/scaffold/rest-rate-limit.test.ts` to `tests/unit/rest-rate-limit.test.ts` (relative `../../src/...` imports stay the same). Later tasks use these promoted paths.

## Working method

From the repository root, run `git status --short` and `npm test` to record the starting point. Note existing changes and any baseline failures. Use the current [core tests](../../../tests/unit/core.test.ts) and [SDK tests](../../../tests/integration/sdk.test.ts) as examples. Each task supplies an observable failure, a small edit and a passing check. Stop after the first green exercise and ask for **“review my diff”**. Repeat for each checkpoint. Stage only your own changes if you choose to commit.

| File | Responsibility after implementation |
| --- | --- |
| `src/server.ts` | Process startup, shared local access check and dispatch into REST or MCP |
| `src/rest/rest.ts` (new) | Route and method selection, bounded JSON input, status codes and one response per request |
| `src/rest/contract.ts` (new) | REST IDs, strict REST answer keys, input checks and JSON output mapping |
| `src/domain/schemas.ts` (new), `src/mcp/mcp.ts` | Shared validation and existing MCP registration |
| `tests/api/rest-http.test.ts` (new) | Loopback integration and MCP compatibility |
| `tests/unit/rest-contract.test.ts` (new) | Mapping, validation and scoring through injected readers |
| `tests/integration/sdk.test.ts` | Check that extracting schemas preserves client behaviour |
| `README.md` | Local usage once all routes work |

Leave the calculations in [prebuild-scoring.ts](../../../src/domain/prebuild-scoring.ts), proposal and assessment logic in [research.ts](../../../src/domain/research.ts) and upstream access in the existing readers. Keep `server.mjs` as the entry point.

### Task 1 • Route one request

**Files** — Modify `src/server.ts` and use [the HTTP starter test](../../../tests/scaffold/rest-http.test.ts).

**Interfaces** — Consume `prebuildFramework` from `src/domain/prebuild-scoring.ts`. Return the raw five-key object in this local exercise. Task 2 finalizes its public keys before release.

- [ ] **Observe the current behaviour.** Run `node server.mjs --http` in one terminal. In a second, use the printed port with these calls. Expect 404, 404, 403 before editing.

```sh
curl -i http://127.0.0.1:8765/v1/framework
curl -i -X POST http://127.0.0.1:8765/v1/framework
curl -i -H 'Origin: https://example.invalid' http://127.0.0.1:8765/v1/framework
```

- [ ] **Read the starter test.** Find where the child chooses a free port, how the test learns the URL, and which assertion should first fail.
- [ ] **Run** `node --test tests/scaffold/rest-http.test.ts`. Expect the first assertion to report 404 instead of 200.
- [ ] **Edit only the route.** Find the shared access check and the `req.url !== '/mcp'` return. Insert the framework branch between them. Set the spec's headers, check the method and end each branch once. The existing `end()` helper wraps a string in an error object. How can you send the rubric as a JSON object?
- [ ] **Restart** the manual server, repeat the curl calls and look for 200, 405 and 403. Stop with Ctrl-C.
- [ ] **Promote the passing HTTP test** as described above. Verify with `node --test tests/api/rest-http.test.ts tests/integration/sdk.test.ts`. Expect both suites to pass.
- [ ] **Checkpoint** — Explain why the MCP POST check would prevent GET. Review `git diff -- src/server.ts` and inspect the new test file separately. Suggested commit `Serve the local framework over HTTP`.

### Task 2 • Make dimension keys stable

**Files** — Create `src/rest/contract.ts`, `src/rest/rest.ts` and `tests/unit/rest-contract.test.ts`. Modify `src/server.ts` and `tests/api/rest-http.test.ts`.

**Interfaces** — Use `PREBUILD_DIMENSIONS`, `PrebuildDimension` and `PrebuildDimensionSpec`. Export `dimensionIds` with `as const satisfies Record<PrebuildDimension, string>`, `type DimensionId = (typeof dimensionIds)[PrebuildDimension]` and `restFramework: Record<DimensionId, PrebuildDimensionSpec & { label: PrebuildDimension }>`. Export `handleRest(req: IncomingMessage, res: ServerResponse): Promise<boolean>` from `src/rest/rest.ts`. False lets the caller continue to MCP.

- [ ] **Replace the temporary GET assertion** with `assert.deepEqual(Object.keys(body), ['market_crowding', 'buyer_pain', 'unit_economics', 'feasibility', 'regulatory'])`. Add `framework maps each ID to one rubric`. Check labels in source order and deep equality with `{label, ...prebuildFramework[label]}`. Check the trailing slash, query string and v2 variants each give 404.
- [ ] **Run** `node --test tests/api/rest*.test.ts tests/unit/rest*.test.ts`. Expect a missing module or old label keys.
- [ ] **Implement the mapping** from the spec in `src/rest/contract.ts`. Derive the public framework from the five IDs and existing levels. Keep one literal source of ID strings.
- [ ] **Move GET** into `handleRest`. Call it after access checks and return on true. Use `sendJson(res: ServerResponse, status: number, value: unknown): void` for JSON and no-store. Set Allow on 405 and preserve the existing 404 for unrecognized paths.
- [ ] **Run** `npm run typecheck` and `node --test tests/api/rest*.test.ts tests/unit/rest*.test.ts`. Expect exact ID and guard checks to pass.
- [ ] **Checkpoint** — Explain which fields can change when a label is edited. Suggested commit `Define stable REST rubric IDs and isolate routing`.

### Task 3 • Share validation and bound JSON requests

**Files** — Create `src/domain/schemas.ts`. Modify `src/mcp/mcp.ts`, `src/rest/rest.ts`, `src/rest/contract.ts`, `tests/integration/sdk.test.ts` and both REST tests.

**Interfaces** — Extract `ideaText`, `researchSchema`, `assessmentSchema`, `answerSchema` and `assessmentFields` (category fields, opportunity and unitCost) from MCP. Define strict `restAssessmentSchema` with the same fields and optional ID answer keys. Export `serveJson(req: IncomingMessage, res: ServerResponse, run: (body: unknown) => Promise<unknown>): Promise<void>` in `src/rest/rest.ts`. Use `InputError` carrying `issues: {path: string, message: string}[]` in `src/rest/contract.ts`.

- [ ] **Write** `MCP input survives extraction` and `REST accepts only public IDs`. Assert trimmed ideas, four-term maximum, strict nested objects, rejection of level 3, blank evidence and internal causes, acceptance of empty answers and three null opportunity ratings with evidence. Check a full dimension label works in MCP and fails in REST. Reverse the test for its ID.
- [ ] **Write** `JSON boundary counts bytes`. Mount `serveJson` with an echo callback on an ephemeral loopback test server, with cleanup. Send valid padded JSON of exactly 1,000,000 bytes, then 1,000,001 bytes in chunks with multibyte text. Expect 200 and 413.
- [ ] **Write** `JSON failures stay local to a request`. Assert 415 for text/plain, application/jsonp or gzip, 400 for empty, malformed or invalid UTF-8 JSON, safe 500 for an unexpected callback failure, and 200 for JSON with charset. Abort a partial upload and confirm a second request succeeds. Assert codes, headers and absence of injected exception text.
- [ ] **Run** `node --test tests/api/rest*.test.ts tests/unit/rest*.test.ts tests/integration/sdk.test.ts`. Expect the new exports to be missing.
- [ ] **Extract schemas** into `src/domain/schemas.ts`. Preserve the prompt input, Zod descriptions, MCP metadata and label-based input. Generate the REST answer shape from the ID map and shared answer schema. Use safe dotted issue paths and the spec's 422 envelope.
- [ ] **Implement the body reader** in `src/rest/rest.ts`. Check media type and encoding, count Buffer bytes, decode UTF-8 with a fatal decoder and parse JSON once. Stop buffering at overflow, discard remaining input and close after the response. Separate parse failures from validation and unexpected exceptions. Check for a disconnected client before writing.
- [ ] **Verify** using `npm test`. Expect existing MCP tests and new transport tests to pass.
- [ ] **Checkpoint** — Explain the difference between valid JSON and a valid assessment. Suggested commit `Share tool validation and bound REST requests`.

### Task 4 • Return research plans

**Files** — Modify `src/rest/rest.ts`, `src/rest/contract.ts` and both REST tests.

**Interfaces** — Consume `researchSchema`, `plan()`, `categoryUrl()`, `research()`, `restFramework` and `serveJson`. In `src/rest/contract.ts` export `type Reader = CategoryBundleReader | CategoryReader`, `checkCategory(input: CategoryInput): void` and `researchPlan(body: unknown, read?: Reader)` returning a promise of the plan JSON.

- [ ] **Write** `plan guides a REST caller offline`. Use the spec's no-category POST. Assert 200, queries `['flaky tests', 'ci retries']`, five ID priorities, null shares, deep framework equality with GET, status ok, exact REST nextStep and absent MCP method. GET here gives 405 and Allow POST. A blank idea gives 422 with path `idea`.
- [ ] **Write** `invalid category stops before retrieval`. Expect 422 and zero calls to a counting reader for a named proposal in the category, a name-only idea with no usable terms, an empty slug, categoryEvidence alone and a URL mismatch. Correct URL plus malformed percentages must give 200 partial, null stats and zero calls.
- [ ] **Write** `partial guidance stays usable`. A reader throwing a sentinel string yields partial, five questions and a sanitized warning. A valid bundle with enrichment warnings yields ok, preserves freshness and puts known shares ahead of null. Test the 39 vs 40 sample threshold.
- [ ] **Run** `node --test tests/api/rest*.test.ts tests/unit/rest*.test.ts`. Expect a missing handler or 404.
- [ ] **Validate before lookup.** Use the shared plan schema and `categoryUrl()`. Handle known proposal failures from `plan()` as safe input issues. Unexpected exceptions go to the 500 handler. Keep excerpt distribution parsing in the core.
- [ ] **Project the plan** from `research()`. Map each priority dimension, substitute `restFramework`, replace nextStep with the spec's REST text and turn primary and enrichment warnings into safe summaries. Keep remaining metadata. In `handleRest` check the method before delegating `POST /v1/research-plans` to `serveJson`.
- [ ] **Verify** with `node --test tests/api/rest*.test.ts tests/unit/rest*.test.ts tests/unit/core.test.ts tests/integration/sdk.test.ts`. Expect all three workflows to pass. Run the offline plan curl from the spec.
- [ ] **Checkpoint** — Explain why a missing category weight still yields 200. Suggested commit `Expose stateless research plans`.

### Task 5 • Score answers and show missing coverage

**Files** — Modify `src/rest/rest.ts`, `src/rest/contract.ts` and both REST tests.

**Interfaces** — Consume `restAssessmentSchema`, `checkCategory()`, `assess()` and the ID map. Produce `toPrebuildAnswers(answers: Partial<Record<DimensionId, RiskAnswer>>): PrebuildAnswers` and `assessment(body: unknown, read?: Reader)` returning a promise of the assessment JSON.

- [ ] **Write** `synthetic excerpt reproduces 75 percent coverage` with the spec's exact POST body. Check 200, host-excerpt, two answered, 25 unweighted, 75 coverage, null weighted score, [25, 50] range, omitted IDs feasibility and regulatory, and price 93.75. Compare all five vector and weight IDs with GET. Add unit_economics level 2 with evidence and assert 100% coverage, 50 score and [50, 50] range.
- [ ] **Write** `zero is evidence and null is unknown`. With a zero level, a separate null level and zero unitCost expect one answer, unweighted 0, evidence preserved for the unknown and price 0. Omit cost and check the price is absent. Empty answers without category yield zero answered, two null scores and a reason. Check supplied opportunity points against `opportunityPoints()`.
- [ ] **Write** `assessment distinguishes unavailable data from invalid inputs`. Cover a failing reader, an internal-only distribution and valid excerpt retry against the shared behaviour table. Assert two unassessed internal rows. Check 422 for wrong URL, blank evidence, unknown ID, level 5, negative cost and incomplete opportunity. Verify dotted issue paths, zero reader calls and 405 with Allow POST on GET.
- [ ] **Run** `node --test tests/api/rest*.test.ts tests/unit/rest*.test.ts`. Expect the new route or adapter to be missing.
- [ ] **Translate supplied answers** by iterating known IDs. Preserve explicit null levels with evidence and omit absent keys. Call `assess()` with the reader. Convert vector dimensions, weight keys and omitted dimensions to IDs. Preserve optional outputs and null weighting. Derive status from primary warnings and use Task 4's warning summaries. Register `POST /v1/assessments`.
- [ ] **Run** `node --test tests/api/rest*.test.ts tests/unit/rest*.test.ts tests/unit/prebuild-scoring.test.ts`. Expect the HTTP response and core calculations to agree. Repeat the spec's assessment curl.
- [ ] **Checkpoint** — Explain why two of five answers can cover 75% of the weight. Suggested commit `Expose evidence assessments with coverage and score ranges`.

### Task 5b • Rate limits and error handling

**Files** — Complete `src/rest/rate-limit.ts` and `tests/scaffold/rest-rate-limit.test.ts`. Modify `src/server.ts`, `src/rest/rest.ts` and `tests/api/rest-http.test.ts`. Record the two budgets in the design.

**Interfaces** — Use the [fill-in scaffold](2026-12-30-falsify-rate-limit-exercise.md). Export `createLimiter(policy: Policy, now?: () => number): () => Decision`. Create one limiter per POST route at listener startup. Supply them to `handleRest` as a third argument keyed by the exact POST paths. Let the integration fixture supply fresh counters and a shared fake clock.

- [ ] **Predict** the five time steps in the exercise before looking at the assertions. You can do the first three sections before Task 1.
- [ ] **Run** `node --test tests/scaffold/rest-rate-limit.test.ts`. Expect blank A to fail. Complete one blank per run and add the bad-policy, zero-time and independent-route tests.
- [ ] **Promote the passing limiter test** following the lab instructions. Write the failing HTTP checks from exercise section 5. Run `node --test tests/api/rest-http.test.ts`. The third request currently reaches the parser or handler.
- [ ] **Connect the decision** after checking the method and before `serveJson`. Complete the error table and the rejection branch. Check single-response behaviour and a safe 500 for unexpected application exceptions.
- [ ] **Choose your settings** in the spec. Use the selected positive integers at startup. Give each integration test fresh counters with explicit fixture settings. Give the coexistence test enough capacity for its entire walkthrough.
- [ ] **Verify** with `node --test tests/api/rest*.test.ts tests/unit/rest*.test.ts`. Expect the fake-clock, concurrency, route isolation and upstream fallback cases to pass without a live lookup.
- [ ] **Checkpoint** — Explain which attempts count and why a blocked retry cannot postpone reset. Suggested commit `Limit local REST attempts and report the retry delay`.

### Task 6 • Check the complete workflow and both protocols

**Files** — Modify `tests/api/rest-http.test.ts` and `README.md`. Review `src/server.ts` and `src/rest/rest.ts` for regressions.

**Interfaces** — Consume Task 1's loopback fixture, all three REST routes and the existing SDK client. Produce an integration test against the same listener and a runnable local walkthrough.

- [ ] **Add** `HTTP MCP and REST coexist`. Connect the SDK `Client` using `StreamableHTTPClientTransport` to the printed MCP URL. Initialize, list the two tools, GET the rubric, POST an offline plan, call MCP research without category and POST a REST assessment. Check plain REST objects and MCP's text envelope, method and tool-specific nextStep. Close the client and child even on failure. Verify GET /mcp gives 405 and a non-JSON MCP POST gives 415.
- [ ] **Add** `the same evidence yields the same diagnostic over both protocols`. Submit Task 5's synthetic excerpt and answers through REST and the MCP score tool. Translate IDs to full labels for MCP. Parse the MCP text once, compare the two sources, unweighted scores, coverage percentages, ranges, null scores and evidence strings. Ignore timestamps. Repeat with the third answer and expect 50 from both.
- [ ] **Run** `node --test tests/api/rest-http.test.ts`. If the protocols interfere, inspect the first branch that returns or consumes the body. Correct the dispatch and rerun until the coexistence test passes.
- [ ] **Document local use** in `README.md`. Link the design, include startup and base URL, show the three routes, identify who gathers evidence and explain partial coverage and local access.
- [ ] **Walk through release** with `node server.mjs --http` and all three curl examples from the spec. Try an invalid answer level, verify 422 and the dotted error path, then repeat GET. Stop the server.
- [ ] **Verify the checkout** with the commands below. Expect clean checks, passing offline tests including SDK and stdio harness, and a diff limited to the reviewed changes. Compare with baseline.

```sh
npm run format:check
npm run lint
npm test
git diff --check
git status --short
```

- [ ] **Checkpoint** — Review the local usage instructions against the contract. Suggested commit `Verify REST and MCP coexistence and document local usage`.

## Release checklist

| Evidence at review | Task |
| --- | --- |
| Guarded GET, 405 and no upstream call | 1 |
| Five keys round-trip, rubric matches the domain | 2, 5 |
| Strict validation, byte limits, safe errors, recovery after invalid input | 3 |
| Category fallback, priority order, freshness and provenance | 4 |
| Empty, partial and complete evidence, optional inputs and internal exclusions | 5 |
| Local limits, exact resets, safe errors and upstream fallback | 5b |
| HTTP MCP, SDK and stdio compatibility, curl walkthrough and repository checks | 6 |

Release after all checkpoints including 5b. To withdraw REST, remove the dispatch and its imports in a focused edit and rerun the original MCP tests. No data migration is necessary.
