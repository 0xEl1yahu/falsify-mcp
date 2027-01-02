# Audit of PRs #17–#19 & Evaluation Workflow Review

> **Date:** 2027-01-02  
> **Repo state audited:** `main` at `cb004c7` (PR #17 `c346399`, PR #18 `ea99476`, PR #19 `cb004c7`)  
> **Status:** **PR #19 artifacts are preserved as exploratory only — NOT classified as a validated baseline.**  
> **Scope of this review:** Documentation only. Zero edits to `src/`, `prompt.md`, `package.json`, `eval/datasets/`, or existing `eval/runs/` artifacts.

**Related docs:** [eval-v2-design.md](eval-v2-design.md) · [eval-v2-plan.md](eval-v2-plan.md) · [AGENTS.md](../AGENTS.md) · [ELIGIBILITY.md](../eval/datasets/v3-baseline/ELIGIBILITY.md) · [PR-3 summary.md](../eval/runs/2027-01-02-baseline-summary/summary.md)

---

## 1. Executive Summary

1. **The 110-case corpus is not ready yet** — and per the approved Phase 2 baseline-first plan ([eval-v2-plan.md](eval-v2-plan.md)), it was *not* a prerequisite for PR-3. Current verified count in `eval/datasets/v3-baseline/` is **12 / 110** (`6/54` `dev`, `4/36` frozen `held_out`, `2/20` winner-only `controls`; `98` remaining; `comparable_companies: []`).
2. **PR #19 must NOT be treated as a validated baseline.** It was merged despite real failures in **model pinning**, **blinding** (especially `backtest`), **self-match detection**, **reproducibility**, and **runner bypass / schema consistency**. All PR #19 files remain preserved append-only as exploratory outputs.
3. **Falsify was invoked externally, not through the installed chat MCP.** Although `~/.gemini/config/mcp_config.json` already registers the installed `falsify` MCP pointing directly to `/Users/elibelilty/Projects/falsify-mcp/server.mjs` (`"disabled": false`), PR #19 spawned subagents that launched child `node server.mjs` stdio processes inside `run_command` and scored results via an ad-hoc inline `node -e` script bypassing `runExperiment()`.
4. **Stop adding evaluation infrastructure.** The project needs **two layers only**:
   1. The existing production MCP and shared backend.
   2. An independent evaluation layer using existing deterministic metrics.
5. **Yes — the core product evaluation can run directly through normal isolated chat sessions** (with and without the installed `falsify` MCP) on natural-language `idea_blinded` strings, subject to three real host-interface constraints documented in §7.

---

## 2. Dataset Readiness (`12 / 110` Verified)

From [eval/datasets/v3-baseline/ELIGIBILITY.md](../eval/datasets/v3-baseline/ELIGIBILITY.md) (`eval/datasets/v2/` remains immutable):

| Split | Verified Eligible | Design Target | Remaining | Notes |
| --- | ---: | ---: | ---: | --- |
| `dev.jsonl` | **6** (`F08, F09, F18, C01, C03, C04`) | `54` | **`48` missing** | `F12` (Fetchr) honestly excluded — no verified pre-cutoff source describing the AI personal-shopper concept. |
| `held_out.jsonl` *(frozen)* | **4** (`F15, F23, C02, C05`) | `36` | **`32` missing** | Strictly frozen; untouched in PR-3. |
| `controls.jsonl` *(isolated)* | **2** (`M01` Airbnb, `M02` Coinbase) | `20` | **`18` missing** | Winner-only starter controls; no household-name failure controls yet (`WeWork` ambiguous, `Theranos` 2014 press blocked/404). |
| **Total** | **12** | **110** | **`98` missing** | `10.9%` of 110-case target. |

Remaining `18` legacy `v2` cases excluded from `v3-baseline`:
- **15** status-only shutdowns lacking verified primary failure causes (`dev`: `F01, F02, F04, F10, F13, F16, F19, F20, F22`; `held_out`: `F03, F05, F07, F11, F17, F21`).
- **2** non-failure acquisitions (`F06` Elucify, `F14` Fello).
- **1** disputed outcome (`F24` CrowdMed).

Additionally, all 12 cases have `comparable_companies: []` (no pre-verified gold comparable list), so retrieval `P@5`/`R@5`/`nDCG@5` cannot be scored yet (`null`).

---

## 3. Audit Matrix: PRs #17–#19 Against Approved Acceptance Criteria

| PR | Acceptance Criterion | Status | Verified Evidence |
| --- | --- | --- | --- |
| **#17** (`c346399`) | Opaque `case_ref` blinding in `runExperiment()` | **Partial** | `eval/runners/run-experiment.ts` (`L50-L71`) strips answer-key fields, and `entityNameLeak` checks `queries`, `comparableCompanies`, `rationale`, and `answers[*].evidence` (`L646-L651`), but omits `citedSources` and `observedOutcomeDisclosure.note`. |
| **#17** (`c346399`) | Fail-closed `backtest` & Loot Drop isolation | **Complete** *(caveat)* | Rejects `assessment_cutoff: null`, validates exact `id` + normalized URL, nulls `lootdrop_snapshot_sha256` on exclusion. Caveat: `sanitizeLootDropBundleForBacktest()` (`L104-L120`) uses `isValidCalendarDate()` (`YYYY-MM-DD` only), so live ISO timestamps (`2026-02-12T20:46:44.988Z`) fail closed due to format mismatch as well as date. |
| **#17** (`c346399`) | Model pinning enforcement | **Partial** | `assertPinnedModel()` (`eval/runners/provenance.ts:66-92`) only rejects a hardcoded alias denylist (`latest`, `preview`, etc.); it accepts arbitrary session tags like `session-2027-01-02`. |
| **#17** (`c346399`) | Self-match exclusion | **Partial** | `scoreRetrievalCase()` (`eval/scorers/retrieval.ts:154-158`) slices `rawTopK` before filtering (good), but uses exact normalized equality (`entity === normalizedTarget`). Parenthetical/product-line variants (`"Coinbase (Coinbase Business / Payments)"`, `"Coinbase Business (formerly Coinbase Commerce)"`) escape detection (`selfMatchCount: 0`). |
| **#17** (`c346399`) | `E0` independence, `held_out` guard, provenance schema | **Complete** | `E0` skips `plan()` and `lootDropReader`; `held_out` throws without `confirmHeldOutMilestone: true`; `RunMetadataSchema` validates `evidence_snapshot_sha256`. |
| **#18** (`ea99476`) | Immutable `v2`, zero cross-split overlap, valid manifest | **Complete** | `eval/datasets/v2/` untouched; `dev=6`, `held_out=4`, `controls=2`, 17/17 snapshots matched; `F12` honestly excluded. Post-cutoff sidebar chrome, author bios, affiliate disclaimers, and stray teasers were stripped in round 2 before merging. |
| **#18** (`ea99476`) | Backtest blinding hygiene of frozen excerpts | **Partial** | `eval/datasets/v3-baseline/evidence/*.json` contain unredacted target company names (`Oico`, `Neverland`, `Airware`, `Plausible`, `Stillwhite`, `Buttondown`, `Airbnb`, `Coinbase`). Supplying those raw excerpts to `E0` `backtest` exposes entity identity to the model even when `idea_blinded` is stripped. |
| **#18** (`ea99476`) | Gold retrieval labels (`comparable_companies`) | **Missing** | All 6 `dev` cases have `comparable_companies: []`. |
| **#19** (`cb004c7`) | **Model pinning** | **Failed** | All 8 `metadata.json` files record `"name": "antigravity-host-agent", "release": "session-2027-01-02"` — a session tag, not an immutable provider model version ID. |
| **#19** (`cb004c7`) | **Blinding** | **Failed** | `backtest` supplied raw source IDs, URLs containing company names, and unredacted financing excerpts (`E0` `dev` echoed names on `6/6` cases; `E0` `controls` recalled `9` peers from pretraining memory). `metrics.json` also used inconsistent `entity_name_or_raw_id_leak_count` semantics (`0` in `live-search` vs. `6`/`2` in `backtest`). |
| **#19** (`cb004c7`) | **Self-match exclusion** | **Failed** | `E0` `live-search` `dev`: `3/6`; `E3` `live-search` `dev`: `4/6`; both `live-search` `control` runs: **`2/2`** (`M01` flagged, `M02` missed as `0` due to exact-match normalization). |
| **#19** (`cb004c7`) | **Reproducibility** | **Failed** | Raw outputs and key map lived in ephemeral `scratch/` outside git. No committed replay script exists. All `live-search` citations (`27/27` `E0`, `29/29` `E3`) are opaque `vertexaisearch.cloud.google.com/grounding-api-redirect/...` URLs (not resolved or archived). `E0` `live-search` latency is `null`, and `E0` `backtest` `control` logged rounded `12000ms` estimates (excluded from summary). |
| **#19** (`cb004c7`) | **Runner & schema consistency** | **Failed** | Bypassed `runExperiment()` and `writeRunDir()`. Used an inline `node -e` script emitting custom snake_case `metrics.json`, mixed `citedSources` shapes (`object[]` vs. `string[]` in `E3-live-search-control`), mixed `observedOutcomeDisclosure` shapes (`object` vs. `string`), `staticSnapshotDate: null` in `E3-live-search-control`, and a circular `pseudoAllowed` set for `live-search` citation validity. |
| **#19** (`cb004c7`) | **Backend freeze, `held_out` isolation, real MCP code, ineligible `E3` `backtest`** | **Complete** | Zero `src/`/`prompt.md`/`package.json` edits; `held_out.jsonl` untouched; `E3` executed real `server.mjs` (`research_idea` + `score_assessment`); `E3` `backtest` marked `ineligible` (`lootdrop_snapshot_sha256: null`, `n_excluded = 6 dev / 2 control`); zero LLM-as-a-judge. |

---

## 4. Why PR #19 Bypassed the Hardened Runner & Installed Chat MCP

### Why subagents were introduced
- Subagents (`invoke_subagent`, type `self`) were used to isolate each arm's context window and run all 6 arm×split batches in parallel without cross-contamination inside one conversation.
- In hindsight, that over-complicated a 6-case experiment that only needed the two requested layers: the existing installed MCP + an independent evaluation layer.

### Installed chat MCP vs. external execution
- Your installed `falsify` MCP in `~/.gemini/config/mcp_config.json` already points directly to `/Users/elibelilty/Projects/falsify-mcp/server.mjs` (`"disabled": false`).
- PR #19 did **not** invoke Falsify through the host's native chat MCP path (`call_mcp_tool` → `falsify:research_idea` / `falsify:score_assessment`).
- Instead, the `E3` subagents launched their own child `node server.mjs` stdio processes via `@modelcontextprotocol/sdk` inside `run_command` — same codebase, **but** outside the normal chat interface.

### Why `runExperiment()` was bypassed (and the bug it caused)
1. `runExperiment()` (`eval/runners/run-experiment.ts:459`) only accepts in-process JS callback providers (`hostProvider`, `searchProvider`, `lootDropReader`), not external chat/MCP transcripts.
2. PR #19 therefore scored saved JSON files with an **ad-hoc inline `node -e` script** that only imported `buildRunMetadata()` and individual `eval/scorers/` functions.
3. **Direct bug introduced:** the inline script called `scoreRetrievalCase(comps, ec.comparable_companies, 5, undefined, ec.company)`, passing `5` into `relevanceByEntity` instead of `k` (arg 4 in `eval/scorers/retrieval.ts:139-145`). It only escaped crashing because `ec.comparable_companies` was `[]` (`Object.entries(5)` returns `[]`).
4. The inline script also skipped `writeRunDir()`, producing custom schemas instead of `ExperimentRunMetrics`, and let `assertPinnedModel()` accept `session-2027-01-02`.

---

## 5. Exact Blinding Breakdown: What Each Model Received vs. Discovered

| Arm / Mode | Supplied by the Experiment *(input prompt)* | Discovered Independently *(web search / MCP / memory)* |
| --- | --- | --- |
| **`E0` `live-search`** (`dev` `6`, `controls` `2`) | **Only** `{ case_ref, category, idea_blinded }`. Zero source IDs, zero URLs, zero excerpts, zero company names, zero MCP tools. | Up to 4 `search_web` calls/case (`24` `dev`, `8` `control`). Live search independently surfaced real companies (`Airware`, `Plausible Analytics`, `Stillwhite`, `Buttondown`, `Airbnb`, `Coinbase`). |
| **`E3` `live-search`** (`dev` `6`, `controls` `2`) | **Only** `{ case_ref, category, idea_blinded }` + instructions to execute `server.mjs` (`falsify_assessment` → `research_idea` → `score_assessment`). Zero source IDs, zero URLs, zero excerpts, zero company names. | Real `research_idea` Loot Drop category context (`staticSnapshotDate: 2026-02-12`) + up to 4 `search_web` calls/case (which independently surfaced `Airware`, `Plausible Analytics`, `Stillwhite`, `Buttondown`, `Airbnb`, `Coinbase`) + real `score_assessment` output. |
| **`E0` `backtest`** (`dev` `6`, `controls` `2`) | **`{ case_ref, category, idea_blinded, assessment_cutoff, preSources }`** — directly leaking target identity (see table below). | `0` web searches, `0` MCP calls. On `controls` (`M01`, `M02`), recalled `9` un-cited competitor names (`HomeAway`, `VRBO`, `Couchsurfing`, `Craigslist`, `eBay`, `BitPay`, `Mt. Gox`, `Blockchain.info`, `Bitstamp`) purely from pretraining memory. |
| **`E3` `backtest`** | Not run (`ineligible`). | None — live Loot Drop snapshot (`2026-02-12`) post-dates all cutoffs (`2011–2023`). |

### Exact `preSources` Passed Into `E0` `backtest` (Why Blinding Failed)

| Opaque Ref | Cutoff | Supplied Source ID(s) | Company-Revealing URL(s) | Excerpt Length(s) |
| --- | --- | --- | --- | --- |
| `case_001` (`F08` Oico) | `2022-01-27` | `F08_s1`, `F08_s2`, `F08_s3` | `infomoney.com.br/...`, `bloomberglinea.com/...oico/`, `startups.com.br/...oico-...` | `3,500`, `3,500`, `2,445` chars |
| `case_002` (`F09` Neverland) | `2021-04-25` | `F09_s1` | `techcrunch.com/...neverland-...` | `2,966` chars |
| `case_003` (`F18` Airware) | `2016-03-31` | `F18_s1`, `F18_s2` | `techcrunch.com/...airware-...`, `techcrunch.com/...allware/` | `3,056`, `3,500` chars |
| `case_004` (`C01` Plausible) | `2021-01-28` | `C01_s1`, `C01_s2` | `plausible.io/blog/open-source-funding`, `plausible.io/blog/growing-saas-mrr` | `2,147`, `1,989` chars |
| `case_005` (`C03` Stillwhite) | `2016-06-22` | `C03_s1` | `mamamia.com.au/second-hand-wedding-dresses-australia/` *(names Still White in text)* | `2,352` chars |
| `case_006` (`C04` Buttondown) | `2023-11-28` | `C04_s1` | `buttondown.com/blog/2023` | `2,321` chars |
| `ctrl_001` (`M01` Airbnb) | `2011-07-25` | `M01_s1` | `techcrunch.com/2011/07/24/airbnb-bags-112-million-...` | `2,904` chars |
| `ctrl_002` (`M02` Coinbase) | `2013-12-12` | `M02_s1` | `ycombinator.com/blog/coinbase-yc-s12-raises-25m-...` | `509` chars |

This reproduced the exact Airbnb-style failure: even though `idea_blinded` itself was properly anonymized, attaching raw IDs (`M01_s1`), company-named URLs (`.../airbnb-...`), and unredacted financing excerpts completely defeated blinding in `backtest`. It also diverged from how the product works — real users supply an idea, not a financing article about an existing company.

---

## 6. Exploratory PR #19 Outputs & Frozen Backend Weaknesses (Unvalidated)

> **Warning:** Treat all PR #19 metrics below as **exploratory observations only**, not a validated benchmark, until a clean re-run passes the criteria you approve.

- **`E0` vs. `E3` `live-search` (`dev`, `n = 6`):**
  - On the 3 active controls (`C01`, `C03`, `C04`), `E3` returned `test`, `narrow`, `test` (`C01`: `39.68`, `C04`: `49.23`, `C03`: `null` `[48.3, 51.7]`), whereas `E0` returned `narrow` on all 3. Both returned `stop` on `F18` (`E3`: `84.10`).
  - On the 3 external failure causes (`competition`, `unsustainable_unit_economics`, `premature_market_entry`), both arms produced identical F1 (`0.50`, `0.80`, `0.00`). Raw `macroF1` favored `E0` (`0.55` vs. `0.26`) only because `E0` also predicted internal-only causes (`exhausted_runway`, `failed_fundraising`) that `E3`'s `prompt.md` deliberately avoids inferring; `E0` also produced `3` false positives on `insufficient_adoption` (`E3`: `0`).
  - Both `E0` and `E3` `controls` exhibited self-matches on **`2/2`** (`M01` and `M02`), and `E3` `controls` exhibited Loot Drop taxonomy drift (`Competition`, `Unit Economics`, `Legal/Regulatory` instead of the 10-cause taxonomy).
- **Real backend observations (frozen — NOT fixed):**
  1. `score_assessment` (`src/domain/prebuild-scoring.ts:163-173`) sets `weighted.score: null` unless `missing < 1e-9` (`100%` coverage). On `F09` and `C03`, abstaining on `Legal & Regulatory Exposure: null` (`3.41%` weight; `96.59%` coverage) suppressed the point score, leaving only `possibleRange`.
  2. Live Loot Drop returned `status: "ok"` with `staticSnapshotDate: 2026-02-12T20:46:44.988Z` (~11 months stale as of `2027-01-02`) and `freshnessGap`: `Marketplace +12`, `Hardware -1`, `Developer Tools +6`, `Financial & Fintech +13`.
  3. Earlier `src/` residuals remain open (documented previously): `mcp.ts` warning sanitization parity, `site-json.ts` telemetry arrays vs. counts, `rate-limit.ts` fixed-window burst, and global distinct-category concurrency cap.

---

## 7. Feasibility: Running Equivalent Prompts in Isolated Normal Chat Sessions

**Yes — running equivalent prompts directly in isolated chat sessions works through the intended product interface with zero new infrastructure:**

- **Layer 1 (production MCP & shared backend):**
  - **With MCP (`E3`):** Fresh isolated chat session with the installed `falsify` MCP enabled (`"disabled": false` in `~/.gemini/config/mcp_config.json`). Supply **only** the natural-language `idea_blinded` string (no `id`, no `url`, no excerpt, no financing article). Host calls `falsify:research_idea` → native `search_web` → `falsify:score_assessment` as a real user would.
  - **Without MCP (`E0`):** Fresh isolated chat session given the **exact same** `idea_blinded` string without Falsify.
- **Layer 2 (independent evaluation):**
  - Capture the chat transcripts and score outputs independently using the existing deterministic metrics (`eval/scorers/`), without subagents, stdio wrappers, or ad-hoc scoring scripts.
- **Note on session creation:** The host's `conversations` API can create isolated top-level chat sessions, or they can be opened manually.

### Three real host-interface constraints (not fixable by extra eval infra)
1. **Clean MCP-off isolation for `E0`:** While `falsify` has `"disabled": false` in `~/.gemini/config/mcp_config.json`, its `instructions.md` and tool declarations remain in the host system prompt for every session. Telling `E0` *"don't call Falsify"* prevents tool calls, **but** true isolation requires temporarily setting `"disabled": true` for the `E0` batch (then restoring `false` for `E3`), or running `E0` in a profile without `falsify` installed.
2. **Exact model checkpoint & cost telemetry:** Chat sessions allow selecting a model tier/name, **not** querying an immutable provider checkpoint SHA or token/cost totals — those must remain explicitly disclosed / `null` unless run via an API/CLI that exposes them.
3. **Live web search is inherently current-day (`2027`):** Sending `idea_blinded` to normal chat sessions with live web search evaluates *"how well Falsify handles a real idea today"* (including matching real startups when descriptions are distinctive) — **not** a leak-free historical pre-cutoff backtest, because pre-cutoff Loot Drop snapshots do not exist (`staticSnapshotDate: 2026-02-12`).

---

## 8. Open Decisions Before Any Further Action

No implementation, re-run, dataset expansion, or backend change is pending until reviewed:

1. **Evaluation path:** Run the 6 `dev` `idea_blinded` strings directly in isolated normal chat sessions (with `falsify` temporarily disabled for `E0` and enabled for `E3`), **or** use an API/CLI exposing immutable `model.release` and token/cost telemetry?
2. **Historical `backtest`:** Accept that pre-cutoff `E3` `backtest` is unavailable (no pre-cutoff Loot Drop snapshots) and focus first on `live-search` through the actual product interface?
3. **Next priority after a clean 6-case baseline:** Expand toward 110 cases under `eval/datasets/v3/` (adding gold `comparable_companies`), run `E1`/`E2`/`E4` ablations, or address any documented `src/` findings?
