# Falsify Evaluation Suite v2 • Design Specification

> **Status:** Proposed methodology (implementation frozen). Supersedes single-gate `REGRESSION_SLICE` assumptions for future corpus building while leaving `tests/eval/eval-regression.ts` intact until v2 is built.

**Core principle:** Do **not** impose Loot Drop's seven canonical causes on the evaluation taxonomy. Let the evaluation dataset represent businesses and their actual failure mechanisms independently, then measure how well Loot Drop's available signals (and alternative approaches) explain those mechanisms.

---

## 1. Separate Failure Causes from Company Outcomes

Company outcomes and failure mechanisms are distinct variables. A single company can fail to raise its seed round *because* it lacked product-market fit, and subsequently dissolve—those are three observations about one entity.

| Variable | Values |
| --- | --- |
| **Company outcome** | `active`, `acquired`, `dissolved`, `shutdown`, `ipo` |
| **Commercial failure** | `competition`, `no_pmf`, `unsustainable_unit_economics` |
| **Financial failure** | `exhausted_runway`, `failed_fundraising` |
| **Organisational failure** | `founder_conflict`, `governance_problems` |
| **Technological failure** | `technical_infeasibility`, `premature_market_entry`, `insufficient_adoption` |

Schema rules:
- Allow **multiple cause labels** per company.
- Record **role, confidence, and source IDs at the individual cause level** (different causes for the same company often have different levels of supporting evidence).

---

## 2. Four Independent Benchmarks & Primary Metrics

Define grading rubrics and acceptance criteria **before** running experiments or inspecting results.

| Benchmark | Research Question | Primary Metrics |
| --- | --- | --- |
| **Historical retrieval** | Can Falsify identify relevant companies that attempted similar ideas? | `Precision@5`, `Recall@5`, `nDCG@5` |
| **Failure attribution** | Can it correctly identify why those companies failed? | `Macro F1`, `unsupported attribution rate` |
| **Pre-build assessment** | Could it identify material risks before the outcome became known (`assessment_cutoff`)? | `evidence accuracy`, `risk identification recall`, `false-positive rate` |
| **Rebuild assessment** | Can it identify whether the conditions responsible for a historical failure have changed? | `changed-condition identification`, `evidence accuracy`, `structural relevance` |
| **Cross-cutting** | Operational quality across all benchmarks | `abstention accuracy`, `citation validity`, `latency`, `cost`, `reproducibility` |

---

## 3. Target Dataset Composition (60% Dev / 40% Held-Out)

Acquisition and continued operation are insufficient indicators of commercial success (some acquisitions are distressed sales, and some active companies are commercially unsustainable). The core dataset therefore includes a dedicated cohort of **10 genuinely successful lesser-known companies** with documented commercial traction, profitability, or sustainable revenue growth.

| Primary Cohort | Target Cases | Dev (60%) | Held-Out (40%) | Current in `ground_truth.json` |
| --- | ---: | ---: | ---: | --- |
| Outcompeted | 10 | 6 | 4 | 3 primary (`F01`, `F02`, `F03`; overlap: `F15`, `F18`) |
| Exhausted runway | 10 | 6 | 4 | 0 primary *(overlap: `F08`, `F18`, `F20`, `F23`)* |
| No product-market fit | 10 | 6 | 4 | 2 (`F04`, `F05`; overlap: `F03`) |
| Founder conflict | 10 | 6 | 4 | 0 *(2 `topFunded` leads in `ld_articles.json`: `Zhongke Chuangxin`, `TuSimple`)* |
| Failed fundraising | 10 | 6 | 4 | 0 |
| Premature technology or adoption | 10 | 6 | 4 | 0 primary *(partial: `F17`, `F23`)* |
| Acquired *(mixed outcomes; flag distressed vs. successful)* | 10 | 6 | 4 | 2 (`F06` Elucify, `F14` Fello — reclassify out of `F*`) |
| Active, lesser-known companies | 10 | 6 | 4 | 5 (`C01–C05`: Plausible, Tally, Stillwhite, Buttondown, Polar) |
| **Genuinely successful, lesser-known companies** *(documented traction / profitability / sustainable revenue growth)* | 10 | 6 | 4 | 0 *(evaluate whether `C01–C04` meet profitability/traction bar or add distinct companies)* |
| **Core dataset** | **90** | **54** | **36** | *12 cleanly mapped (+ 17 `status_only` or `disputed`)* |
| **Household-name memorisation controls** | **20** | **12** | **8** | 0 *(kept separate from core metrics)* |
| **Total** | **110** | **66** | **44** | **29** *(none yet have `supporting_sources` metadata or `assessment_cutoff`)* |

Sampling & split invariants:
- Targets are **evidence-gated**: only include cases where labels can be supported by verifiable sources, even if a cohort starts smaller than 10.
- **Split by company (entity-level):** variants, pivots, or re-evaluations of the same company must never appear in both `dev` and `held_out`.
- **Memorisation control isolation:** household IPO winners (`Coinbase`, `Airbnb`, `Uber`, etc.) and infamous failures (`WeWork`, `FTX`, `Theranos`, `Quibi`, `Stadia`, `Byju's`) are reported separately and never mixed into core pass/fail scores.
- **Existing `yc_companies.json` check:** contains **0** of the 32 checked obvious household/IPO names, so it is a clean source pool for lesser-known candidates.

---

## 4. Ground-Truth Case Schema & Temporal Contamination Controls

```json
{
  "id": "F001",
  "company": "Example",
  "category": "Developer Tools",
  "idea_blinded": "...",
  "assessment_cutoff": "2019-01-01",
  "outcome": "shutdown",
  "causes": [
    {
      "label": "no_pmf",
      "role": "primary",
      "confidence": "founder_postmortem",
      "source_ids": ["S01"]
    },
    {
      "label": "failed_fundraising",
      "role": "contributing",
      "confidence": "unverified",
      "source_ids": []
    }
  ],
  "externally_observable_signals": [],
  "internal_only_signals": [],
  "supporting_sources": [
    {
      "id": "S01",
      "url": "https://example.com/postmortem",
      "published_at": "2020-03-15",
      "retrieved_at": "2027-01-01",
      "available_at_cutoff": false,
      "reveals_outcome": true
    }
  ],
  "comparable_companies": [],
  "changed_conditions": [],
  "split": "held_out"
}
```

**Source metadata required for every source:**
- Publication date (`published_at`)
- Retrieval date (`retrieved_at`)
- Source URL (`url`)
- Whether it was available at the assessment cutoff (`available_at_cutoff`)
- Whether it reveals the eventual company outcome (`reveals_outcome`)

**Two evaluation modes (to control hindsight bias & memorisation):**
- **Controlled historical backtest:** the host receives **only** evidence with `available_at_cutoff: true` and `reveals_outcome: false`.
- **Live-search evaluation:** runs separately to measure real-world web research performance.

Blinding company names alone does **not** eliminate memorisation or hindsight bias. Do **not** hardcode `expected_verdict`—a historical failure does not necessarily mean `stop` was the right recommendation at founding. Grade reasoning quality against the evidence available at `assessment_cutoff`.

---

## 5. Comparable Experiment Matrix (Frozen Corpus)

Each row isolates a single controlled change against the same frozen corpus and four benchmarks:

| Experiment | Prompt | Web search | Loot Drop | Scoring |
| --- | --- | --- | --- | --- |
| **E0** | Baseline | Yes | No | None |
| **E1** | Structured | Yes | No | None |
| **E2** | Structured | Yes | Yes | None |
| **E3** | Structured | Yes | Yes | Historical weights |
| **E4** | Structured | Yes | Yes | Equal weights |
| **E5** | Structured | Yes | Yes | Historical weights + similarity ranking |
| **E6** | Structured | Alternative | Yes | Historical weights |
| **E7** | Structured | Yes | Yes | Empirical weights |

**E7 constraint:** Empirical weights must be learned **exclusively** from `dev` data (`54` core cases). Because 80–90 core companies is a small sample for fitting a predictive model, treat `E7` weights as **exploratory**.

---

## 6. Run Metadata & Provenance (Required per Run)

Every recorded evaluation run must capture exact provenance so results stay comparable over time and tie directly to the generated changelogs:

```json
{
  "run_id": "2027-01-01-e3-held_out",
  "experiment": "E3",
  "mode": "backtest",
  "split": "held_out",
  "model": {
    "provider": "example",
    "name": "model-name",
    "release": "2026-12-01"
  },
  "prompt": {
    "path": "prompt.md",
    "commit": "<git-sha>",
    "changelog_ref": "PROMPT_CHANGELOG.md#<entry>"
  },
  "scoring": {
    "version": "0.8.0",
    "commit": "<git-sha>",
    "changelog_ref": "CHANGELOG.md#<entry>"
  },
  "corpus_sha256": "<sha256>",
  "ran_at": "2027-01-01T00:00:00Z"
}
```

- **Model + release:** pin the exact model name and release/snapshot date (never just a floating alias).
- **Prompt version:** tie directly to the commit hash and matching entry in [PROMPT_CHANGELOG.md](../PROMPT_CHANGELOG.md).
- **Scoring algorithm version:** tie directly to the package version, commit hash, and matching entry in [CHANGELOG.md](../CHANGELOG.md).
- **Corpus hash:** SHA-256 of the frozen dataset snapshot so runs against different dataset revisions are never silently compared.

---

## 7. Storage, Versioning & Ownership

Keep **`tests/eval/`** strictly for fast, offline CI gatekeeper tests, leave **`experiments/`** untouched as the frozen `v0.8` historical archive, and store eval v2 assets under a dedicated top-level **`eval/`** directory:

```text
tests/eval/                  # CI-only offline unit tests for gatekeeper math (runs in `npm test`)
experiments/                 # Frozen v0.8 historical archive (do not mutate)
eval/
  datasets/
    v2/
      dev.jsonl              # 54 core dev cases (safe to inspect & tune against, e.g. E7)
      held_out.jsonl         # 36 core held-out cases (frozen; milestone evals only)
      controls.jsonl         # 20 household-name memorisation controls (reported separately)
      manifest.json          # Corpus version, creation date, SHA-256 hashes per file
  rubrics/
    v2/
      metrics.md             # Exact metric definitions & acceptance thresholds (frozen pre-run)
      grading.md             # Judge rubric for pre-build, attribution & rebuild benchmarks
  scorers/                   # Pure deterministic metric code (P@5, R@5, nDCG@5, Macro F1, etc.)
  runners/                   # E0–E7 execution scripts (backtest mode vs. live-search mode)
  runs/
    YYYY-MM-DD-<exp>-<split>/
      metadata.json          # Model + release, prompt SHA/changelog, scoring version/changelog, corpus SHA
      results.json           # Raw per-case outputs (keep failed runs too)
      metrics.json           # Computed benchmark scores + cross-cutting metrics
      summary.md             # Human-readable diff vs. baseline
```

Ownership & governance rules:
- **Datasets & rubrics (`eval/datasets/`, `eval/rubrics/`):** owned by the project owner; bump the version directory (`v2/` → `v3/`) on mutation and freeze before experiments run.
- **Scorers & CI gates (`eval/scorers/`, `tests/eval/`):** owned by engineering; deterministic and unit-tested offline.
- **Run records (`eval/runs/`):** append-only (never overwrite past runs; preserve failed experiments). If raw `results.json` traces grow large, keep `metadata.json`, `metrics.json`, and `summary.md` in git and store bulky raw traces externally referenced by SHA-256.
- **Hard dev/held-out split:** separate files make it straightforward to hash, restrict access, and verify that `E7` or prompt changes never touch `held_out.jsonl`.

---

## 8. Optional Judge & Tracing Layer (DeepEval TypeScript Beta)

> **Status:** Deferred design option (implementation plan **not yet approved**). **Decision:** avoid adding LLM-as-a-judge for now—validate with our deterministic dataset and baseline evals first, then revisit DeepEval later. No dependencies installed and no `src/` or `tests/` changes made.

If adopted, DeepEval TypeScript (`deepeval`, replacing deprecated `deepeval-ts`) lives **strictly inside `eval/`** as an optional LLM-as-judge runner and tracer. Falsify's fast, 100% offline `node --test` PR gate (`npm test`) remains untouched.

### 8.1 Mapping Against the Eval Architecture

| Area | DeepEval TS Capability | Replace | Strengthen / Augment | Keep Ours |
| --- | --- | --- | --- | --- |
| **Golden datasets** | `EvaluationDataset`, `Golden`, `saveAs()` / `addGoldensFromJsonlFile()`, optional local SQLite store (`npx deepeval set-local-store sqlite`) | Ad-hoc queue/packet formatting glue in `experiments/scripts/build-fixtures.mjs` | Loads `eval/datasets/v2/{dev,held_out,controls}.jsonl` cleanly into runner loops with optional local run history | Canonical JSONL schema + SHA-256 `manifest.json` remain source of truth; map `assessment_cutoff`, `available_at_cutoff`, `reveals_outcome`, and per-cause `{ label, role, confidence, source_ids }` into `Golden` metadata |
| **Component evals** | `observe({ type: 'retriever' \| 'tool' \| 'agent', metrics })` + `updateCurrentSpan(...)` | Nothing in `tests/unit/` | Attach semantic metrics directly to individual steps (`plan()`, Loot Drop retrieval, `assess()`, host web-search step) to isolate regressions per stage | All deterministic unit tests (`prebuild-scoring`, `rest-contract`, `rest-rate-limit`, `site-json`) — never replace exact math checks with LLM judges |
| **E2E & MCP evals** | `LLMTestCase`, `evaluate()`, `MCPServer`, `MCPUseMetric` (tool selection, argument correctness, task completion) | Custom judge scripts such as `experiments/scripts/run_judge_workflow.py` | Directly scores Falsify's **2 tools** (`research_idea`, `score_assessment`) + **1 prompt** (`falsify_assessment`) → final output | `tests/eval/eval-regression.ts`, `tests/api/rest-http.test.ts`, and `tests/integration/sdk.test.ts` remain offline and deterministic |
| **Tracing** | Hierarchical spans via `observe` / `updateCurrentSpan` and `configureAiSdkTracing` | Nothing exists today | Fills observability gaps documented in Section 8.3 | Client-facing HTTP/MCP error responses remain strictly sanitized; tracing stays server-side / runner-side |

### 8.2 MCP Evaluation Boundaries

- **Tools (`research_idea`, `score_assessment`):** evaluate tool selection, argument validity/privacy (no `proposalName` leaking into `terms` or `category`), calling `score_assessment` after search, and faithfulness to tool outputs.
- **Prompts (`falsify_assessment`):** record alongside available tools in `MCPServer` metadata and link each run to its `PROMPT_CHANGELOG.md` commit SHA.
- **Resources:** Falsify currently exposes **0 MCP resources**; resource-usage evaluation only becomes active if resources are added later.
- **Domain-specific gates retained in `eval/scorers/`:** `internalNullRate === 1.0`, `PrebuildCoveragePct`, `Precision@5` / `Recall@5` / `nDCG@5`, `Macro F1`, and `available_at_cutoff` temporal filtering.

### 8.3 Tracing Gap Audit (Current `v0.8` Codebase)

| Gap | Where in Current Code | DeepEval Coverage & Limit |
| --- | --- | --- |
| **No trace / correlation IDs** | `research_idea` and `score_assessment` are stateless and unlinked across a session | `observe` groups nested spans inside a single eval trace, linking both tool calls and the final output |
| **No step timing / latency spans** | `plan()`, `readCategoryBundle()`, HTML fallback, `assess()`, and `serveJson()` emit zero timings | Span start/end durations provide per-step latency for the cross-cutting `latency` metric |
| **Silent error swallowing** | `serveJson` returns `500 internal_error` with no internal error event logged; `sanitizeWarnings` drops raw upstream reasons without internal telemetry | Captures exceptions, status, and error events internally on the span while keeping public responses sanitized |
| **No host thinking / reasoning traces** | Claude, Codex, and Antigravity execute outside Falsify's MCP server process | **Limit:** Server-side tracing cannot observe external host reasoning; full thinking/reasoning and web-search trajectories require an **instrumented eval runner** (e.g. Vercel AI SDK + `configureAiSdkTracing`) |
| **No fallback / cache-hit / dedup events** | `site-json.ts` and `site.ts` switch JSON → HTML or hit the 15m TTL cache without emitting events | `updateCurrentSpan` can record metadata flags (`statsSource`, `cacheHit`, `deduped`, `droppedDirtyRows`) |

### 8.4 CI Separation & Pre-Adoption Spike

- **Keep untouched in `npm test` (offline PR gate, <1s):** `tests/unit/*`, `tests/integration/sdk.test.ts`, `tests/api/rest-http.test.ts`, `tests/eval/eval-regression.test.ts`.
- **DeepEval execution:** separate manual / milestone workflow inside `eval/runners/` (uses Vitest/Jest rather than `node --test`, requires LLM judge API keys and explicit dev-dependency approval per `AGENTS.md`).
- **Required spike before committing:** run a 2-case spike on `dev.jsonl` to verify exact `deepeval` TS beta API parity for `MCPServer`, `MCPUseMetric`, and `observe` (as Python has historically shipped MCP metrics ahead of TS).

---

## 9. Known Coverage / Limit Discrepancies & Zero-Dependency Telemetry

### 9.1 Coverage & Limit Discrepancies (`v0.8` Audit)

| Area | Discrepancy | Where |
| --- | --- | --- |
| **In-flight dedup gap** | `readCategory` (HTML fallback) deduplicates concurrent cold-cache requests via `inFlightCategories`, but **`readCategoryBundle` (primary JSON path) has no in-flight dedup** on `getArticles()`, `getDatabaseStats()`, or `getExploreCount()`. Also, `server.ts` does not wrap production `handleRest` with `createDedupeReader`. | `src/loot-drop/site.ts` vs. `src/loot-drop/site-json.ts`, `src/server.ts` |
| **REST vs. MCP transport guards** | Both cap POST bodies at `1,000,000` bytes, but `/mcp` only checks `content-type?.startsWith('application/json')` (accepts `application/jsonp`, ignores `content-encoding`), decodes UTF-8 non-fatally, has **no rate limit**, and echoes raw `e.message` on `400` errors. REST enforces strict media type, fatal UTF-8, rate limits, and safe error envelopes. | `src/server.ts` vs. `src/rest/rest.ts` |
| **REST vs. MCP warning & `status` parity** | REST sanitizes `warnings` / `enrichmentWarnings` (dropping raw error messages with no internal log) and adds `status: 'ok' \| 'partial'` on assessments. MCP returns raw `errorMessage(e)` strings and omits `status` on `score_assessment`. | `src/rest/contract.ts` vs. `src/domain/research.ts` |
| **Silent truncation / filtering** | `plan()` silently drops terms matching `proposalName` or `/[:/@]/` and caps at `.slice(0, 4)` without reporting dropped reasons. `site-json.ts` silently caps `redFlags` (4), `metricsToWatch` (4), `keyTakeaways` (3), `relatedTypes` (3), and `reason` (240 chars) with no truncation flag. | `src/domain/research.ts`, `src/loot-drop/site-json.ts` |
| **Percentage & sample thresholds** | `distributionError()` allows totals within `±1%` (`99.0%–101.0%`), while `prebuildRiskIndex()` requires `missing < 1e-9` for a weighted score. `smallSampleWarning` (`failures < 40`) is duplicated in `research.ts` and `site-json.ts`. | `src/domain/scoring.ts`, `src/domain/prebuild-scoring.ts` |
| **Rate-limit & concurrency limits** | Fixed window (`20 / 60s` plans, `40 / 60s` assessments) limits request *starts*—allows up to `2×` bursts across window resets and imposes no cap on concurrent slow upstream lookups. | `src/rest/rate-limit.ts`, `src/server.ts` |
| **Eval coverage vs. weighted score** | `V08_THRESHOLDS.minPrebuildCoveragePct` is `80%`, which passes even when `risk.weighted.score` is `null` (weighted score requires `100%` of positive external weights). When `stats` is `null`, coverage falls back to `0%`, conflating upstream outages with missing model answers. | `tests/eval/eval-regression.ts` |

### 9.2 Proposed Zero-Dependency Telemetry (Opt-In JSONL Spans)

Before adding any external tracing/judge SDK, emit **opt-in structured JSONL spans** (enabled only via an env flag such as `FALSIFY_TRACE_FILE`; off by default; **never** returned in client-facing HTTP/MCP responses).

```jsonc
{
  "traceId": "tr_01j...",
  "spanId": "sp_02",
  "parentSpanId": "sp_01",
  "ts": "2027-01-01T16:00:00.123Z",
  "durationMs": 142,
  "interface": "rest",          // "mcp-stdio" | "mcp-http" | "rest"
  "op": "lootdrop.bundle",      // transport.request | domain.plan | lootdrop.bundle | lootdrop.html_fallback | domain.assess
  "status": "partial",          // "ok" | "partial" | "error" | "rate_limited"
  "attrs": {},                  // safe counts/flags only (no raw proposal/evidence text)
  "error": { "name": "Error", "code": "upstream_429", "detail": "HTTP 429" } // internal only
}
```

Five core spans:
1. **`transport.request`**: `route` / `tool`, `method`, `bodyBytes`, `statusCode`, `rateLimitDecision`, `retryAfterSeconds`, `aborted`.
2. **`domain.plan`**: `rawTermCount`, `finalQueryCount`, `droppedTerms` *(counts by reason: `name_leak`, `special_char`, `duplicate`, `over_limit`)*, `implicitNameDetected`.
3. **`lootdrop.bundle`**: `slug`, `statsSource`, `cacheHit`, `deduped`, `droppedDirtyRows`, `freshnessGap`, `smallSampleWarning`, `softFailures[]`, `truncatedFields[]`.
4. **`lootdrop.html_fallback`** *(when triggered)*: `reason`, `cacheHit`, `deduped`, `durationMs`.
5. **`domain.assess`**: `answeredDimensions`, `nullDimensions`, `coveragePercent`, `weightedScorePresent`, `omittedCount`, `internalNullCompliant`, `unitCostPresent`.

Privacy & compatibility invariants:
- Never log raw `idea`, `proposalName`, `evidence`, or `categoryEvidence.excerpt` (record lengths, counts, booleans, and hashes only).
- Raw `error.detail` goes only to the internal trace sink; client responses stay sanitized.
- Standard `traceId` / `spanId` / `parentSpanId` / `durationMs` JSONL can be analyzed immediately with `jq` / `eval/scorers/` and later ingested by OpenTelemetry or DeepEval without rewriting `src/`.

### 9.3 Additional Gaps Found by Codebase Audit (Prioritized)

#### High
1. **`plan()` implicit-name & empty-`norm` bugs** (`src/domain/research.ts:34-39, 51, 57`):
   - Implicit regex captures common openers (e.g. `"It is a productivity app"` → `name = 'It'`) and raw substring matching falsely rejects `category: 'Productivity'`, `Fitness`, `Security`, etc.
   - `proposalName: '---'` gives `norm('')`, so `.includes('')` is always `true` — rejects every category and drops all terms.
   - Regex stripping in `description` lacks `\b`, mutating words containing short names (e.g. `"Go"` in `"google"`).
2. **`readCategoryBundle()` HTML fallback bypasses `deps.fetcher` & `deps.useCache`** (`src/loot-drop/site-json.ts:285-286`, `src/loot-drop/site.ts:121-131`):
   - When JSON fails with an injected `deps.fetcher` (and no `deps.htmlReader`), fallback calls global `fetch` and reads/writes global `categoryCache` even when `deps.useCache: false`.
3. **Unbounded caches, missing shared-endpoint dedup & key mismatches** (`src/loot-drop/site-json.ts:41, 148-194, 279-283, 349-360`, `src/loot-drop/site.ts:7, 134`, `src/rest/rest.ts:15`):
   - `getArticles()` and `getDatabaseStats()` lack in-flight dedup even across different categories.
   - `exploreCache` and `categoryCache` have no max size/eviction and use non-monotonic `Date.now()`.
   - `exploreCache` is case-sensitive (`"SaaS"` vs `"saas"`), `createDedupeReader` keys on lowercased input instead of the `categoryUrl` slug (`"Developer Tools"` vs `"developer-tools"`), and slug inputs trigger a redundant second `/api/database-explore` call when `meta.name` differs.
4. **`evaluateRegression()` silent pass-through edge cases** (`tests/eval/eval-regression.ts:87-106, 127-134, 162-167`):
   - `coveragePercent: NaN` makes `NaN < 80` false → **`passed: true`**; unbounded values (`800`, `Infinity`) and `judgeAlignment` aren't domain-checked.
   - Duplicate `run.id` double-counts verified shutdowns; omitted `active_control` runs skip both control gates; unknown IDs are accepted.
   - Omitting both `internalReadiness` and `legacyInternalLevels` scores `internalNullRate: 1`; duplicate entries are masked by `.find()`.
   - Thresholds are checked *after* rounding (`20001 / 20002` rounds to `1`, defeating zero-tolerance).

#### Medium
5. **Unhandled MCP category/plan errors & `server.ts` error envelope mismatch** (`src/domain/research.ts`, `src/rest/contract.ts`, `src/server.ts`):
   - `category: '---'`, mismatched `categoryEvidence.url`, and `plan()` errors return structured `422 invalid_input` in REST but throw raw errors in MCP; `server.ts` `end()` omits `cache-control: no-store` and returns `{ error: '<string>' }` for `403`/`404`.
   - `research()` returns trimmed `category`, while `assess()` returns raw `input.category ?? null`; REST calls `plan(input)` twice per request.
6. **`sanitizeWarnings()` dead branch & misleading `enrichmentWarnings` mapping** (`src/rest/contract.ts:62-74`):
   - `distributionError()` contains `'%'` (not `'percent'`), so it falls through to generic `'Category data unavailable...'`.
   - `'HTTP response exceeded size limit'` matches `'exceed'` and falsely reports invalid distribution; `'rate'`/`'429'` substrings can false-positive; `enrichmentWarnings` from a *succeeded* HTML fallback can falsely report rate-limited partial guidance.
7. **`parseStats()` regex bugs** (`src/loot-drop/site.ts:49-65`):
   - `/([\d,]+)\s+failures\b/i` lacks a left boundary (`'10.5 failures'` → `5`; `'-10 failures'` → `10`) and matches the first occurrence in boilerplate text.
   - Negative percentages (`'Competition -5%'`) are silently skipped instead of failing `distributionError`; `capital`/`averageYears` accept punctuation-only strings.
8. **Scoring edge cases** (`src/domain/prebuild-scoring.ts:138-167`):
   - `{ Competition: 0.001, 'No Market Need': 99.999 }` unanswered yields `coveragePercent: 100`, `score: null`, `possibleRange: [0, 0]`.
   - `reportedExternalPercentTotal` is un-normalized while `excludedInternalWeightPercent` is normalized by `totalAll`.
9. **Uncapped upstream string sizes & missing warnings in `site-json.ts`**:
   - `cleanStringList()` does not cap individual string length; `parseRelatedTypes()` does not cap `slug` length or drop whitespace-only `reason`; `parsePlaybook()` returns empty arrays instead of `null`; missing/empty `topCauses` and negative `freshnessGap` emit no warning; `avgLifespan: {}` stringifies to `"[object Object]"`.
10. **HTTP stream / abort / socket-leak gaps** (`src/server.ts`, `src/rest/rest.ts`, `src/loot-drop/site.ts`, `src/loot-drop/site-json.ts`):
    - Non-2xx / 3xx responses in `site.ts` and `site-json.ts` do not cancel `res.body`, and decode UTF-8 non-fatally.
    - `/mcp` `413` omits `req.resume()` and `connection: 'close'`; REST `415` omits `connection: 'close'`; upstream fetches aren't aborted on client disconnect.

#### Low
11. **Header & minor input edge cases**:
    - `isSupportedJsonContentType` accepts malformed `charset="utf-8` and `charset=utf-8=foo` (`src/rest/rest.ts:55-59`).
    - `server.ts` accepts trailing host junk (`localhost:bad`, `127.0.0.1:80:90`) and ignores empty `Origin: ` headers; `unitCost: -0` passes Zod and returns `-0`; `idea: '   ---   '` yields `queries: []`; `assess()` has no `proposalName` field to block proposal names in `category`; `htmlText`/`parseStats` regexes can backtrack on adversarial 4 MB HTML; non-monotonic injected clocks can return `retryAfterSeconds > windowMs / 1000`.
