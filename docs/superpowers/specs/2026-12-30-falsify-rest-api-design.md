# Falsify REST API v1 • Design specification

**Proposed · 30 December 2026 · Based on the v0.8 working tree**

[Implementation plan and first exercise](../plans/2026-12-30-falsify-rest-api.md) · [Current MCP workflow](../../../README.md) · [Research method](../../../prompt.md)

## Decision

Give a local application or a script three JSON routes. It can display the scoring rubric, turn a proposal into a research plan, and score the evidence it collects. The two POSTs return their results immediately within the HTTP request. Each accepts all the inputs it needs. There is no investigation ID, database, background job or required call order.

A founder can start with a question like “Would teams pay for automatic flaky-test triage?” The plan suggests searches and identifies which assumptions to check. The founder or their agent checks competitor shutdowns, buying behaviour, alternatives and pricing, then records the evidence. The assessment reports how strongly that evidence supports each risk level. The host weighs conflicting sources, chooses `stop`, `narrow`, `test` or `build`, and proposes a small test with a baseline and threshold.

**A score alone cannot select the verdict.** A single decisive finding can outweigh a low average. A fully automated verdict would require a separate search, citation and decision workflow. Saved histories, accounts, public access, browser integration and post-launch operating diagnostics are outside this local v1.

## Which type of API fits Falsify?

**Keep MCP for agents. Add a typed, operation-oriented HTTP API for other applications.** This uses ordinary HTTP methods, paths and JSON with a versioned contract. The two POSTs behave like function calls (RPC). The framework is a read-only resource. This distinction matters when a caller asks where to retrieve an assessment later. In v1 the caller holds the result.

| Caller or need | Best fit | Reason |
| --- | --- | --- |
| An MCP host that already has search and can call tools | Existing MCP over stdio or `/mcp` | The prompt, tool descriptions and validation already guide the host through the decision. This client can use Falsify today. |
| A local form backed by a server, CLI or automation | Versioned JSON over HTTP | A form can render the rubric, submit a sparse answer object and display the returned score, coverage and warnings directly. |
| An application written in TypeScript in the same process | Direct calls to `research()` and `assess()` with validated input | The exported functions already accept data objects and optional readers. |
| A team revisiting evidence across many proposals | Future saved investigations and revisions | Introduce IDs when the server must own history, attribution and comparisons. That changes the retention and access requirements. |
| A service that conducts the searches itself | Future job API | A long investigation could return 202 and a job URL for progress and cancellation. A stream could report milestones while the worker runs. |

### How the data drives the design

The plan contains an ordered list of priorities. The answers form a sparse map with at most five keys. The result combines an ordered evidence vector, a nullable weighted result, a two-number range and separate provenance. JSON objects preserve the named answers and explicit nulls. Arrays preserve order where it matters. A client should treat framework keys as a set and use priorities for display order.

For example, a UI can read `priorities[0].dimension`, look up that key in `prebuildFramework`, render the three levels, and submit the same key in `answers`. It should show “unknown” for null and display level zero as an observed answer. For the result, show `risk.weighted.possibleRange` when weights exist and the score is null. If the entire weighted object is null, show `risk.reason` beside the unweighted score.

**One endpoint is enough for a scoring-only client.** A client that already has evidence can start at `POST /v1/assessments`. A caller looking for an idea-to-verdict experience needs a new owner for search and citations. Combining the two POSTs today would hide the point at which the evidence must be gathered.

The current two operations return predictable documents. GraphQL becomes worth revisiting if clients start querying saved and linked proposals, sources and revisions in many combinations. A single generic `POST /tools` would make application clients learn a second tool-dispatch convention. Keep the existing MCP protocol for that use case. Separate streaming or subscription infrastructure can wait until there are intermediate results to deliver.

### Contract and evolution

Use Zod for shared runtime input checks and TypeScript for the response mappings. For external integrations, publish an OpenAPI description of these three paths when the HTTP shapes settle. Include the nullable risk fields, strict answer keys, error variants and example fixtures. Check it against route tests before generating clients. A machine-readable schema is a follow-up deliverable once a consumer needs it.

The current MCP adapter serializes the tool result into a text content block. A future structured tool result can share the domain output while retaining the text block for existing clients. Keep MCP's label keys and REST's public IDs covered by parity tests. Compare the same evidence, category source and numerical result after translating keys and ignoring timestamps.

## Where the API fits

| Existing code | Responsibility | REST implication |
| --- | --- | --- |
| [server.mjs](../../../server.mjs) and [server.ts](../../../src/server.ts) | Select stdio or an HTTP listener. HTTP currently accepts only `POST /mcp`. | Dispatch REST after the local access check and before the MCP path, method, body and transport checks. |
| [mcp.ts](../../../src/mcp.ts) | Registers the prompt and tools, validates with Zod, wraps JSON in MCP text and adds the research method. | Share the validation rules. Give REST clients ordinary JSON. |
| [research.ts](../../../src/research.ts) | `plan()` filters search terms. `research()` adds guidance and priorities. `assess()` combines guidance and scores. | Call the same functions with the same injectable category reader. |
| [types.ts](../../../src/types.ts) and [prebuild-scoring.ts](../../../src/prebuild-scoring.ts) | Define the five dimensions, questions, anchors, weights and internal exclusions. | Translate public IDs at the HTTP boundary. Use the existing rubric and math. |
| [site-json.ts](../../../src/site-json.ts) and [site.ts](../../../src/site.ts) | Read Loot Drop JSON, fall back to HTML, validate and cache category data. | Keep provenance, missing values, small samples and freshness visible. |

```text
node server.mjs                 → stdio → MCP tools ───────────────┐
node server.mjs --http          → local access check              │
                                  ├─ POST /mcp → MCP tools ───────┤
                                  └─ /v1/* → JSON + Zod + ID map ─┤
                                                                  ↓
                          prebuildFramework  ·  research()  ·  assess()
                                                      ↓
                                       optional category guidance
                                      /                         \
                       caller-supplied excerpt          cached Loot Drop reader
```

Keep the dependency direction from both adapters into the domain. REST can use the core without starting an MCP session, parsing tool text or loading the prompt into the response. Reuse Node HTTP and Zod. Keep `server.mjs` as the entry point and use the existing TypeScript execution model.

## HTTP contract

Proposed local base URL **`http://127.0.0.1:8765`** with `node server.mjs --http`. `PORT` overrides the port. The startup line currently prints the MCP URL. Use the same host and port with the paths below. Before implementation, these paths return 404.

| Method and exact path | Required input | Success |
| --- | --- | --- |
| `GET /v1/framework` | None | 200 with five rubric entries |
| `POST /v1/research-plans` | `idea` | 200 with queries, priorities and guidance |
| `POST /v1/assessments` | `answers` | 200 with a diagnostic and evidence coverage |

- Local, non-browser clients only. Bind to `127.0.0.1`. Accept Host `127.0.0.1` or `localhost` with an optional port. Reject requests carrying an Origin header. Run the access check before routing. Use the existing listener's 403 body. Keep public hosting, authentication and cross-origin browser support as a separate deployment decision.
- Match the raw request target exactly. Query strings, trailing slashes and unknown versions have no route. Check method before reading a body. GET requires no Content-Type or payload. All success and REST error responses use `application/json` and `Cache-Control: no-store`. The shared access rejection uses the listener's existing headers.
- POST accepts UTF-8 `application/json`, including `; charset=utf-8`. Compare the media type case-insensitively after removing parameters. Reject other media types and non-identity content encodings. Count at most **1,000,000 bytes** while streaming, including chunked bodies. Stop buffering on overflow and deliver 413 before closing the connection. Reject malformed JSON or invalid UTF-8 with 400.
- Return plain JSON objects. POST computes a result, with no saved resource or Location header. Repeating a call may change the timestamp and category data. Clients retain their own evidence and results. Keep sensitive inputs out of URLs and logs.
- Within v1, IDs, field meanings and null semantics are stable. Clients should tolerate added response fields. Request objects are strict at every level. Breaking changes require a new version.

### Framework and stable keys

Use these **proposed** keys everywhere REST identifies dimensions. Labels come from the current source. An earlier sketch used different wording. In particular the current code uses *Crowding* and *Buyer Pain*. MCP continues to use the full labels. The first local exercise can return the raw object to learn routing, then introduce these keys before clients depend on the route.

| REST ID | Current dimension label | Historical cause |
| --- | --- | --- |
| `market_crowding` | Market Crowding & Differentiation | Competition |
| `buyer_pain` | Buyer Pain & Switching Urgency | No Market Need |
| `unit_economics` | Structural Unit Economics | Unit Economics |
| `feasibility` | Technical & Distribution Feasibility | Product/Tech Failure |
| `regulatory` | Legal & Regulatory Exposure | Legal/Regulatory |

The GET result is an object keyed by ID. Each value has `label`, `cause`, `question` and `levels` (three strings indexed by risk level). Use the same representation for `prebuildFramework` on a plan. A client can use these keys directly in `answers`. Render questions from the framework and retain the IDs when sorting by priority.

```sh
curl -i http://127.0.0.1:8765/v1/framework
```

### Research plans

```sh
curl -i http://127.0.0.1:8765/v1/research-plans \
  -H 'Content-Type: application/json' \
  -d '{"idea":"Detect flaky tests in CI before release","kind":"feature","terms":["flaky tests","CI retries"]}'
```

| Field | Rule |
| --- | --- |
| `idea` | Required, trimmed text of 1–6,000 characters |
| `kind` | Optional `product` or `feature`. An omitted kind yields `proposal` in the response. |
| `proposalName` | Optional, trimmed text of 1–6,000 characters. Helps filter the name out of public queries. |
| `terms` | Optional array of up to four trimmed public terms, 1–60 characters each. Empty or omitted uses derived terms. |
| `category`, `categoryEvidence` | Optional inputs shared with assessments. See category behaviour below. |

**Selected response fields** for this offline request. Each of the five priorities also carries its question.

```json
{
  "status": "ok",
  "proposal": { "name": null, "idea": "Detect flaky tests in CI before release", "kind": "feature" },
  "queries": ["flaky tests", "ci retries"],
  "category": null,
  "stats": null,
  "nextStep": "Gather current evidence, check incumbent shutdowns, then POST /v1/assessments."
}
```

The full response also includes `checked` (UTC timestamp), `framework` (source URL), `prebuildFramework`, `priorities` and all shared guidance fields. Every priority has `dimension` (ID), `mappedCause`, `sharePercent` (number or null) and `question`. Order by descending reported share with missing shares last. The caller checks all five, including those missing from the category. Preserve zero shares.

Use the exact REST `nextStep` above. The tool-specific `method` added by MCP stays in MCP. For the full method, see [prompt.md](../../../prompt.md). The host reviews queries for privacy, investigates the buyer's current workaround and switching costs, compares paid, open-source and bundled alternatives and checks primary evidence for direct precedents. Keep source links in evidence.

### Assessments

An assessment needs no plan ID or idea. Supply the same category and excerpt as the plan when applicable. Each call resolves the data independently. Compare source and snapshot metadata when results must be reproducible.

| Field | Rule |
| --- | --- |
| `answers` | Required object. Zero to five ID keys. Each supplied answer requires `level` of 0, 1, 2 or null and trimmed `evidence` of 1–2,000 characters. |
| `opportunity` | Optional object containing all three of `market`, `scalability`, `difficulty`. Each requires a nullable `value` and the same evidence rule. Allowed values are low/medium/high, integers 1–5 and easy/medium/hard respectively. |
| `unitCost` | Optional finite nonnegative number, including zero. Pass costs in consistent units. |
| `category`, `categoryEvidence` | Same optional inputs as a research plan. |

Zero means lower risk, one means intermediate, two means higher. Use the rubric text. Omit a dimension when untouched, or send `{"level":null,"evidence":"No published pricing found."}` to explain a gap. Both leave it unanswered. An empty `answers` object gives a baseline with no observed score. The scorer accepts evidence text as supplied. The host verifies claims and links.

**Reproducible example with synthetic figures.** The excerpt exercises the fallback parser locally. The percentages and buyer statements are test fixtures.

```sh
curl -i http://127.0.0.1:8765/v1/assessments \
  -H 'Content-Type: application/json' \
  -d '{
    "category": "Developer Tools",
    "categoryEvidence": {
      "url": "https://www.loot-drop.io/deep-dive/developer-tools",
      "excerpt": "100 failures\nCompetition 40%\nNo Market Need 20%\nUnit Economics 20%\nRan Out of Cash 20%"
    },
    "answers": {
      "market_crowding": { "level": 1, "evidence": "Two paid rivals offer similar features." },
      "buyer_pain": { "level": 0, "evidence": "Three teams paid to replace manual triage." }
    },
    "unitCost": 100
  }'
```

**Selected response fields**

```json
{
  "status": "ok",
  "statsSource": "host-excerpt",
  "risk": {
    "answeredDimensions": 2,
    "maxDimensions": 5,
    "unweightedScore": 25,
    "weighted": {
      "coveragePercent": 75,
      "excludedInternalWeightPercent": 20,
      "score": null,
      "possibleRange": [25, 50],
      "omittedDimensions": ["feasibility", "regulatory"]
    },
    "reason": null
  },
  "requiredPriceFor20PercentGrossMarginAfter25PercentCostReduction": 93.75
}
```

**Why the range is 25–50.** Levels 1 and 0 contribute 50 and 0 to the simple average. Removing 20 internal percentage points leaves 80 external points. The answered dimensions cover 60 of those 80. Market crowding contributes 40/80 × 50 = 25. The missing unit economics answer could add 0–25. Answering it at level 2 would yield a weighted score of 50 even if the two zero-weight dimensions stayed unknown.

| Assessment field | Shape and interpretation |
| --- | --- |
| `source`, `checked`, `category`, `status` | Source label, ISO timestamp, category or null, and the same guidance status as plans. REST adds status to the existing assessment result. Use `statsSource` to distinguish caller-supplied figures. |
| `risk.vector` | Five entries with dimension ID, mappedCause, level and evidence. Missing entries return null and an empty string for level and evidence. |
| `risk.unweightedScore` | Average over answered levels scaled to 0–100. Null for zero answers. Show `answeredDimensions` alongside `maxDimensions`. |
| `risk.weighted`, `risk.reason` | Null result with reason when weights are unavailable. Otherwise includes source, historicalFailures, reportedExternalPercentTotal, excludedInternalWeightPercent, weights keyed by ID, omittedDimensions as IDs, coveragePercent, score, possibleRange and interpretation. |
| `internalReadiness` | Two entries with cause, status `unassessed_internal`, null level and note. Cash and team risks require operating data. |
| `opportunity` | Null or provenance, ratings and points for market, scalability and ease, as computed by the core. |
| `requiredPriceFor20PercentGrossMarginAfter25PercentCostReduction` | Present only with `unitCost`. Calculated as cost × 0.75 / 0.8. |

A weighted score requires complete coverage of positive weights. Preserve the core's nulls and rounding. Missing historical shares appear in `omittedDimensions`. A missing answer can still have a positive weight. Report the range until coverage is complete. A score measures risk on the rubric. It cannot estimate a failure probability or establish willingness to pay.

## Category behaviour shared by both POSTs

A generic `category` is trimmed to 1–80 characters. Use the existing `categoryUrl()` slug rule. `categoryEvidence` requires that category, its exact generated `url` (max 256 characters) and a trimmed `excerpt` (1–4,000 characters). A caller may retry once with the returned URL and the published failure count and percentage rows. Treat the excerpt as caller-supplied. The server parses it locally.

| Condition | HTTP and body | What the client can do |
| --- | --- | --- |
| No category | 200, `ok`, null stats and source, empty warnings | Continue without category weights. |
| Valid figures, optional enrichment fails | 200, `ok` with `enrichmentWarnings` | Use the available figures and disclose the gap. |
| Lookup fails, distribution invalid or matching excerpt cannot be parsed | 200, `partial`, null stats, `warnings` | Show the questions or unweighted result. Retry with a correct excerpt if available. |
| Valid matching excerpt | 200, `ok`, `statsSource: "host-excerpt"` | Attribute the figures to the caller. |
| No usable slug, missing category for evidence, or URL mismatch | 422 before retrieval | Correct the inputs. |
| Valid distribution has only internal shares | 200, `ok`, assessment has `risk.weighted: null` and a reason | Review the unweighted result. |

Status tracks primary guidance warnings. An incomplete answer set alone leaves status `ok`. Use `risk.weighted` and `coveragePercent` to decide what to display.

Both calls return `categoryUrl`, `statsSource`, `stats` (url, failures, sharesPercent, capital, averageYears), `smallSampleWarning`, `warnings` and `enrichmentWarnings`. Preserve optional context as `staticSnapshotDate`, `liveCount`, `freshnessGap`, `globalCanonicalTotal`, `globalBaseline`, `playbook` and `relatedTypes`. Missing enrichments use the core's nulls or empty arrays. The small-sample flag applies below 40 failures. Keep historical cause names in category data. Only dimension references use REST IDs.

The reader requests structured articles, global statistics and the category count concurrently, and can fall back to HTML. Its in-process cache lasts 15 minutes. These calls can outlast a typical local scoring request. Give clients time for the primary lookup and fallback. A missing category skips retrieval. A generic category name or slug can go to Loot Drop. Keep private names out of category inputs. Take care with query suggestions derived from the proposal before using external search.

## Local rate limits

**Proposed learning exercise.** The local HTTP process has a finite budget for the two REST computations. Each can trigger several category requests. Give each route a separate counter so a burst of planning requests leaves capacity for scoring. Local programs share the listener. A process restart clears the counters. This design keeps investigation data with the caller and holds only two counters and reset times for admission.

| Operation | Requests per window | Window in seconds |
| --- | --- | --- |
| POST research plans | **____** | **____** |
| POST assessments | **____** | **____** |

Choose positive integers after trying the [rate-limit exercise](../plans/2026-12-30-falsify-rate-limit-exercise.md). These blanks are intentional. The test fixture uses a tiny artificial budget. The framework, MCP HTTP and stdio bypass these counters. A local allowance is shared across all callers, irrespective of connection, forwarding headers or category. It controls incoming REST calls. Outbound Loot Drop requests have a separate lifecycle.

1. Run the local access check, route match and method check first. Those rejections keep their existing status.
2. For a matching POST, reserve a slot synchronously before the first body read or lookup. A slot covers one attempt, including invalid bodies, disconnects and downstream failures. A blocked attempt consumes no slot and cannot move the deadline.
3. Start each fixed window with its first admitted attempt. At or after expiry, the next attempt starts a fresh window. Use an injected monotonic clock. This simple policy allows bursts on either side of a reset. It limits starts per window and gives no separate limit on concurrent work.
4. On exhaustion send one 429 with a whole-second delay until reset, rounded up. Stop before parsing, validation, scoring and retrieval. Close the rejected upload connection after the response. The client waits at least the indicated delay and retries at most once if it still needs the result.

Example response when the next slot is 1.25 seconds away

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
Cache-Control: no-store
Retry-After: 2

{"error":{"code":"rate_limited","message":"Request limit reached. Wait before retrying."}}
```

If Loot Drop throttles a lookup, preserve the existing fallback. Available HTML figures still support weighting. With no usable figures, return 200 partial and a safe warning. Reserve the client-facing 429 for Falsify's own exhausted quota. A caller can keep working from the partial response. See [HTTP 429](https://www.rfc-editor.org/rfc/rfc6585#section-4) and [Retry-After](https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3).

## Errors and compatibility

REST errors use a stable machine code and a human-readable message. Validation issues carry dotted paths. Use an empty path for a root error. Never echo proposal text, evidence, stack traces or raw exception messages in REST errors. Map raw upstream warning strings to safe summaries while retaining which information is missing. The existing listener handles shared access failures and unknown paths.

```json
{
  "error": {
    "code": "invalid_input",
    "message": "Check the request fields.",
    "issues": [{ "path": "answers.buyer_pain.level", "message": "Expected 0, 1, 2 or null." }]
  }
}
```

| Status | Body or code | Trigger |
| --- | --- | --- |
| 400 | `invalid_json` | Empty, malformed or invalid UTF-8 JSON |
| 403 | Existing `{"error":"Forbidden"}` | Local access check fails before routing |
| 404 | Existing `{"error":"Not found"}` | Unknown path including query or trailing slash |
| 405 | `method_not_allowed` and `Allow` header | Known REST path, wrong method |
| 413 | `body_too_large` | POST exceeds the byte cap |
| 415 | `unsupported_media_type` | Unsupported POST media type or encoding |
| 422 | `invalid_input` with issues | JSON fails schema or proposal/category checks |
| 429 | `rate_limited` and `Retry-After` | The local REST route has exhausted its window |
| 500 | `internal_error` | Unexpected failure outside the recoverable guidance path |

After admission, validate client inputs before calling an upstream reader. Keep unexpected exceptions distinct from known input failures. Let the existing functions handle distribution and availability errors. If a connection closes mid-read, stop work and avoid writing a second response. A failure during an assessment never creates a saved record.

MCP keeps both tools, its prompt, its native dimension labels, method text, nextStep and error handling. An old client can still initialize and list tools over HTTP and stdio. The new REST routes have no MCP content wrapper. Future external deployment needs a separate decision on caller identity, origin policy, usage limits and how to handle supplied evidence.

## Acceptance and release

1. A client can use each route independently and complete the example offline. A framework key works unchanged in answers, priorities, vectors, weights and omissions.
2. Missing data, zero, unknown and missing historical shares remain distinguishable. The worked example and a fully covered example match the existing scorer.
3. Invalid inputs return the documented status and never trigger a category lookup. A failed lookup still yields a useful result.
4. Local access restrictions, HTTP MCP initialization and tool discovery, SDK tests and stdio continue to work. A REST request never needs an MCP transport.
5. Both quotas recover at their exact deadlines. Rejected uploads stop before body parsing, preserve the deadline and return a useful delay. Optional upstream failures still produce usable results.
6. Run the offline suite and curl walkthrough in the [implementation plan](../plans/2026-12-30-falsify-rest-api.md). Publish the README usage section only when all three routes pass. Rolling back the route dispatch removes REST access without data migration.
