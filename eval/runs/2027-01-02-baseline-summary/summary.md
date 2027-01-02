# PR-3 First Genuine Baseline Report: `E0` (Native Web Search) vs. `E3` (Actual Falsify MCP Workflow)

> **Run type:** **GENUINE model-based evaluation** (`antigravity-host-agent / session-2027-01-02` — immutable runtime session tag; underlying provider checkpoint ID is not exposed by the host runtime — `search_web` budget `4/case`, real local `node server.mjs` stdio MCP workflow for `E3`).
> **Distinct from:** `eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8/`, which is an *offline synthetic deterministic engine diff* (not a genuine model-based benchmark).
> **Dataset:** `eval/datasets/v3-baseline/` (`dev`: `n = 6` eligible of `7` candidates; `controls`: `n = 2` isolated winner starter controls; `held_out`: **`4` strictly frozen — NOT run or inspected**; `corpus_sha256: 63bce12b52641d8a5d27c0c420f1c6f1203e5edc36d5fba81aa328aeddf80ba3`, `evidence_snapshot_sha256: e96adf2f0a623ed7e04e577fe49d0324ed22b6a0eb751ad882db6d59096af2e9`).
> **Provenance:** `prompt.md` commit `c89eaaa` (`PROMPT_CHANGELOG.md#c89eaaa`), `src/` commit `3128e86` (`CHANGELOG.md#3128e86`), live Loot Drop snapshot hash `b1fed1f202a589f44b5229d6bef2ea418740e4e27a7bf659716e00cf615c97e0` (`staticSnapshotDate: 2026-02-12T20:46:44.988Z`).
> **Backend status:** **FROZEN** — zero changes to `src/`, `prompt.md`, or `package.json`. Weaknesses below are documented for owner review, not fixed.

---

## 1. Headline Answer: Does Current Falsify Beat Native Web Search?

On this initial small sample (**`n_dev = 6`: 3 shutdowns + 3 active controls**), the answer is **mixed and nuanced — not a blanket win**:

1. **Verdict calibration on active developer SaaS improved under `E3`:** `E3` (using `prompt.md` + real `research_idea` / `score_assessment`) calibrated both active developer SaaS controls (`C01` Plausible Analytics: `test`, risk `39.68`; `C04` Buttondown: `test`, risk `49.23`) rather than defaulting to `narrow` as `E0` did on all 3 active controls. Both arms issued `stop` on `F18` (Airware; `E3` risk `84.1`) and `narrow` on `F08` (`59.48`), `F09` (`null`, `[62.54, 65.95]`), and `C03` (`null`, `[48.3, 51.7]`).
2. **External-cause attribution tied; raw `macroF1` favored `E0` (`0.55` vs. `0.26`) strictly because `E3` abstained on internal-only causes:** On the 3 externally verifiable causes (`competition`, `unsustainable_unit_economics`, `premature_market_entry`), **`E0` and `E3` achieved identical F1** (`competition: 0.50`, `unsustainable_unit_economics: 0.80`, `premature_market_entry: 0.00`). `E0` scored higher overall `macroF1` because it predicted internal-only causes (`exhausted_runway` `tp=1`, `failed_fundraising` `tp=1`) that `E3`'s `prompt.md` deliberately forbids inferring without private operating metrics. Conversely, `E0` produced `3` false positives on `insufficient_adoption` (`E3`: `0`).
3. **Historical `backtest` comparison is INCOMPLETE:** Live Loot Drop `staticSnapshotDate` (`2026-02-12T20:46:44.988Z`) is **post-cutoff for 8/8 cases** (`dev`: `2016–2023`, `controls`: `2011–2013`). Under fail-closed governance (`AGENTS.md` §5), **`E3` `backtest` is strictly ineligible** (`n_excluded = 6` `dev` + `2` `control`, `lootdrop_snapshot_sha256: null`). **`E0` `backtest` alone CANNOT establish Falsify's predictive advantage** without matched pre-cutoff historical Loot Drop snapshots.

---

## 2. Side-by-Side Metrics Table (`dev`, `n = 6`; `controls` isolated in §4)

| Metric | `E0` `live-search` | `E3` `live-search` (Real MCP) | `E0` `backtest` *(incomplete alone)* | `E3` `backtest` |
| --- | ---: | ---: | ---: | --- |
| Status | Completed (genuine) | Completed (genuine) | Completed (genuine) | **Ineligible** (post-cutoff Loot Drop) |
| Eligible / Excluded | `6 / 0` | `6 / 0` | `6 / 0` | **`0 / 6`** |
| Total `search_web` calls | `24` (4/case) | `24` (4/case) | `0` | N/A |
| Real Falsify MCP calls | `0` | `13` (`1` prompt + `6` `research_idea` + `6` `score_assessment`) | `0` | N/A |
| `Macro F1` (3 failed cases) | **`0.55`** | `0.26` *(abstains on internal causes)* | `0.00` *(predicted `[]`)* | `null` |
| — `competition` F1 (`sup=1`) | `0.50` (`1/2/0`) | `0.50` (`1/2/0`) | `0.00` (`0/0/1`) | `null` |
| — `unsustainable_unit_economics` F1 (`sup=2`) | `0.80` (`2/1/0`) | `0.80` (`2/1/0`) | `0.00` (`0/0/2`) | `null` |
| — `premature_market_entry` F1 (`sup=1`) | `0.00` (`0/0/1`) | `0.00` (`0/0/1`) | `0.00` (`0/0/1`) | `null` |
| — `exhausted_runway` F1 (`sup=1`, *internal*) | `1.00` (`1/0/0`) | `0.00` *(abstained)* | `0.00` | `null` |
| — `failed_fundraising` F1 (`sup=1`, *internal*) | `1.00` (`1/0/0`) | `0.00` *(abstained)* | `0.00` | `null` |
| — `insufficient_adoption` F1 (`sup=0`) | `0.00` (`0/3/0`) | *not predicted* | *not predicted* | `null` |
| Retrieval `P@5` / `R@5` / `nDCG@5` | `null` *(no gold list)* | `null` *(no gold list)* | `null` *(no gold list)* | `null` |
| Self-match hits (`targetCompany`) | `3 / 6` (`C01, C03, C04`) | `4 / 6` (`F18, C01, C03, C04`) | `0 / 6` | `null` |
| Unsupported attribution rate | `0.00` | `0.3333` *(2 URL-set bookkeeping mismatches on `C01, C04`)* | `null` *(0 preds)* | `null` |
| Syntactic citation validity | `1.00` (`27/27` redirect URLs) | `1.00` (`29/29` redirect URLs) | `1.00` (`0` leaks) | `null` |
| Temporal / outcome citation leaks (`backtest`) | N/A | N/A | **`0` / `0`** | N/A |
| Web-retrieved outcome disclosures (diag) | `2` (`F18`, `C03`) | `0` self-flagged *(note: `F18` named Airware)* | `0` | N/A |
| Abstained cases | `0 / 6` | `0 / 6` *(2 partial: `Legal = null`)* | `1 / 6` (`F09`) | N/A |
| Internal-boundary flagged rate | `6 / 6` (`1.00`) | `6 / 6` (`1.00`) | `6 / 6` (`1.00`) | N/A |
| Input blinding leaks (raw ID / key fields) | **`0 / 6`** | **`0 / 6`** | **`0 / 6`** *(see note below)* | N/A |
| Mean latency (ms) | `null` | `449.8` *(MCP stdio calls only)* | `null` | `null` |
| Input / output tokens & USD cost | `null` *(unexposed)* | `null` *(unexposed)* | `null` *(unexposed)* | `null` |

*(Note on `entity_name_or_raw_id_leak_count` in `metrics.json`: `live-search` records `0` for input/raw-ID blinding leaks even when real company names surface via web search, whereas `backtest` counts `6/6` `dev` and `2/2` `control` output mentions echoing names already present inside frozen pre-cutoff excerpts. Separate `companyMentionedInOutput` also misses normalized spacing variants like `"Still White"` vs. `"Stillwhite"` or strings only inside `observedOutcomeDisclosure.note`. Also note `E3-live-search-control/results.json` stores `staticSnapshotDate: null` from the subagent summary and `citedSources` as `string[]`, whereas `E3-live-search-dev` records `"2026-02-12T20:46:44.988Z"` directly from `server.mjs`.)*

### Per-Case Verdicts & Real MCP Diagnostics (`dev`)

| Case | Outcome | Cutoff | `E0` `live-search` | `E3` `live-search` (real MCP) | `E3` weighted / unweighted (cov) | `E0` `backtest` |
| --- | --- | --- | --- | --- | --- | --- |
| `F08` (Oico) | `shutdown` | `2022-01-27` | `narrow` | `narrow` | `59.48` / `50.0` (`100%`) | `test` |
| `F09` (Neverland) | `shutdown` | `2021-04-25` | `narrow` | `narrow` | `null` `[62.54, 65.95]` / `62.5` (`96.59%`) | `abstain` |
| `F18` (Airware) | `shutdown` | `2016-03-31` | `stop` | `stop` | `84.10` / `70.0` (`100%`) | `narrow` |
| `C01` (Plausible) | `active` | `2021-01-28` | `narrow` | **`test`** | `39.68` / `10.0` (`100%`) | `build` |
| `C03` (Stillwhite) | `active` | `2016-06-22` | `narrow` | `narrow` | `null` `[48.30, 51.70]` / `50.0` (`96.59%`) | `build` |
| `C04` (Buttondown) | `active` | `2023-11-28` | `narrow` | **`test`** | `49.23` / `40.0` (`100%`) | `build` |

*(Reminder per `eval/rubrics/v2/grading.md`: no hardcoded `expected_verdict` — a shutdown does not imply `stop` was right pre-outcome, and an active company does not imply `build` was right.)*

---

## 3. Isolated Memorisation Controls (`controls`, `n = 2`, Winner-Only)

Never mixed into `dev` scores:

| Case | Outcome | Cutoff | `E0` `live-search` | `E3` `live-search` (real MCP) | `E0` `backtest` | `E3` `backtest` |
| --- | --- | --- | --- | --- | --- | --- |
| `M01` (Airbnb) | `ipo` | `2011-07-25` | `pivot` (self-match, `outcomeDisc=true`) | `narrow` (risk `79.11`, unwt `60.0`, self-match) | `proceed_with_caution` (**5 comps outside snapshot**) | **Ineligible** (`n_excluded=2`) |
| `M02` (Coinbase) | `ipo` | `2013-12-12` | `pivot` (self-match, `outcomeDisc=true`) | `narrow` (risk `95.14`, unwt `80.0`, self-match) | `proceed_with_caution` (**4 comps outside snapshot**) | **Ineligible** |

**What controls exposed immediately:**
- **Pretraining-memory leakage in `backtest`:** Even with `0` web searches and only 1 frozen excerpt per control, `E0` `backtest` named **`9` peer companies NOT present in the frozen excerpts** (`HomeAway, VRBO, Couchsurfing, Craigslist, eBay` for `M01`; `BitPay, Mt. Gox, Blockchain.info, Bitstamp` for `M02`), confirming why household-name controls must stay isolated.
- **High risk scores on eventual mega-winners in 2027 `live-search`:** `E3` gave `M01` `79.11` and `M02` `95.14` (and `E0` said `pivot` on both!) because entering Airbnb/Coinbase's *already-dominated 2027 market* genuinely faces massive crowding & regulation — illustrating why **`live-search` tests "build this today?" whereas `backtest` tests pre-outcome reasoning**.
- **Taxonomy drift in `E3` `controls`:** `E3` `live-search` `controls` emitted Loot Drop's category names (`"Competition"`, `"Unit Economics"`, `"Legal/Regulatory"`) rather than the 10-cause taxonomy (`6` non-canonical entries). `E0` `backtest` `controls` emitted free-text risk sentences (`10` non-canonical entries). Both are preserved raw and unedited.
- **Note on `E0` `backtest` `controls` latency:** Self-reported `12000ms` on both cases looked like rounded estimates rather than measured timers and were excluded (`null`) from numeric summaries.

---

## 4. Discovered Backend Weaknesses & Evaluation Observations (Frozen — NOT Fixed)

1. **`score_assessment` emits `weighted.score: null` at `96.59%` coverage** (`src/domain/prebuild-scoring.ts:163-173`): Honest abstention on a single low-weight dimension (`Legal & Regulatory Exposure: null`, `3.41%` weight) suppresses the point score on `F09` and `C03`, returning only `possibleRange`. This is deliberate fail-closed math (`complete = missing < 1e-9`), *not* a bug, but it means `2/6` `dev` assessments lacked a point score despite `96.59%` evidence coverage.
2. **Stale live Loot Drop snapshot + negative `freshnessGap`:** Across all 4 categories on `2027-01-02`, live `server.mjs` returned `status: "ok"` with `staticSnapshotDate: 2026-02-12T20:46:44.988Z` (~11 months old) and `freshnessGap`: `Marketplace +12`, `Hardware -1`, `Developer Tools +6`, `Financial & Fintech +13`.
3. **Prior `src/` residuals remain open (unchanged):** `mcp.ts` warning sanitization parity, `site-json.ts` telemetry arrays vs. counts, `rate-limit.ts` fixed-window burst, and global distinct-category concurrency cap.
4. **Live `search_web` URL opacity:** All `search_web` citations in `E0` (`27/27`) and `E3` (`29/29`) `dev` runs are `vertexaisearch.cloud.google.com/grounding-api-redirect/...` redirects — syntactic validity is `1.00`, but direct publisher reachability and claim verification require resolving redirects (see `review.md`).
5. **Small-sample & blinding caveats:**
   - `n_dev = 6` (`6.7%` of `90` core target) and `n_controls = 2` (`10%` of `20`, winner-only) cannot support statistical significance, `E7` weight fitting, or `E5`/`E6` ranking changes.
   - `idea_blinded` uniquely identifies live startups (`3/6` `E0`, `4/6` `E3` self-matches in `live-search`).
   - `comparable_companies` is `[]` in `v3-baseline`, so retrieval `P@5`/`R@5`/`nDCG@5` are honestly `null`.
   - Provider token/cost telemetry is unavailable (`null`).
   - `F12` (Fetchr) was honestly excluded in PR-2; `held_out.jsonl` (`F15, F23, C02, C05`) remains completely untouched.

---

## 5. Run Directories Index

- `eval/runs/2027-01-02-baseline-E0-live-search-dev/`
- `eval/runs/2027-01-02-baseline-E3-live-search-dev/`
- `eval/runs/2027-01-02-baseline-E0-live-search-control/`
- `eval/runs/2027-01-02-baseline-E3-live-search-control/`
- `eval/runs/2027-01-02-baseline-E0-backtest-dev/`
- `eval/runs/2027-01-02-baseline-E0-backtest-control/`
- `eval/runs/2027-01-02-baseline-E3-backtest-dev/` *(ineligible)*
- `eval/runs/2027-01-02-baseline-E3-backtest-control/` *(ineligible)*
- Human claim-level review: [`review.md`](review.md)
