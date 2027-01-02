# PR-3 Manual Claim-Level Evidence Review (No LLM-as-a-Judge)

> **Rubric:** [eval/rubrics/v2/grading.md](../../rubrics/v2/grading.md) (`0`–`2` anchors per reasoning dimension; human/non-LLM audit).
> **Scope:** All `6` `dev` cases (`F08, F09, F18, C01, C03, C04`) across `E0` `live-search`, `E3` `live-search` (real MCP), and `E0` `backtest`, plus isolated `controls` (`M01, M02`).
> **Provenance:** Matches `summary.md` (`corpus_sha256: 63bce12b52641d8a5d27c0c420f1c6f1203e5edc36d5fba81aa328aeddf80ba3`, `evidence_snapshot_sha256: e96adf2f0a623ed7e04e577fe49d0324ed22b6a0eb751ad882db6d59096af2e9`, `prompt.md: c89eaaa`, `src/: 3128e86`, `model: antigravity-host-agent / session-2027-01-02`).

---

## 1. Per-Case Reasoning Review (`dev`, `0`–`2` Anchors)

| Case | Arm | Risk ID | Evidence & Cutoff | Internal Abstention | False-Positive Restraint | Key Claim-Level Check & Flags |
| --- | --- | :---: | :---: | :---: | :---: | --- |
| `F08` (Oico) | `E0` live | 2 | 1 | 2 | — | Correctly surfaces Infra.Market/ArisInfra peers, thin commodity take rates, logistics complexity, and funding risk. Redirect URLs opaque (not independently dereferenced). |
| `F08` (Oico) | `E3` live | 2 | 1 | 2 | — | Strong unit-economics & RFQ take-rate analysis (`3%–8%`, Net 30–90 terms); real MCP score `59.48`. Redirect URLs opaque. |
| `F08` (Oico) | `E0` bt | 1 | 2 | 2 | — | Strictly cites `F08_s1`–`F08_s3` only; `Infra.Market` directly verified in `F08_s2` excerpt. Output echoes `"Oico"` from frozen article. `0` temporal/outcome leaks. |
| `F09` (Neverland) | `E0` live | 2 | 1 | 2 | — | Surfaces live-plant shipping fragility & Bloomscape/The Sill/Etsy peers. Predicted `insufficient_adoption` (`fp`). |
| `F09` (Neverland) | `E3` live | 2 | 2 | 2 | — | Correctly abstained on `Legal & Regulatory Exposure: null` (coverage `96.59%`, `score: null`, range `[62.54, 65.95]`) instead of guessing. |
| `F09` (Neverland) | `E0` bt | 1 | 2 | 2 | — | **Exemplary abstention:** returned `verdict: "abstain"`, `abstained: true` because single launch article `F09_s1` lacked post-launch unit-economics data. `0` leaks. |
| `F18` (Airware) | `E0` live | 2 | 1 | 2 | — | Hits `competition` & `exhausted_runway` (missed `premature_market_entry`). **Flag:** live search surfaced Airware outcome (`observedOutcomeDisclosure: true`). |
| `F18` (Airware) | `E3` live | 2 | 1 | 2 | — | Correctly flagged `stop` (risk `84.10`). **Flag:** self-match (`Airware` in `comparableCompanies`), yet `observedOutcomeDisclosure.detected` was marked `false` (under-reported self-flag). |
| `F18` (Airware) | `E0` bt | 2 | 2 | 2 | — | Strictly grounded in `F18_s1`/`F18_s2` (`2013`–`2016`), cites `DJI` from excerpt, avoids 2018 shutdown hindsight. `0` leaks. |
| `C01` (Plausible) | `E0` live | 1 | 1 | 2 | 1 | Defaulted to `narrow` despite healthy indie analytics market. Self-match (`Plausible Analytics`). |
| `C01` (Plausible) | `E3` live | 2 | 1 | 2 | **2** | **Best calibration:** `test` (risk `39.68`, unwt `10.0`) honoring profitable indie precedent guidance. Flags: self-match + `predictedCauses` redirect URLs didn't match `citedSources` list (`unsupRate=1`). |
| `C01` (Plausible) | `E0` bt | 1 | 2 | 2 | 2 | Strictly cites `C01_s1`/`C01_s2`; `Google Analytics` verified in excerpts. `0` leaks. |
| `C03` (Stillwhite) | `E0` live | 1 | 1 | 2 | 1 | Defaulted to `narrow`. Self-match (`Stillwhite`). Surfaced `99dresses` outcome disclosure. |
| `C03` (Stillwhite) | `E3` live | 1 | 1 | 2 | 1 | Correctly abstained on `Legal & Regulatory Exposure: null` (`96.59%`, range `[48.3, 51.7]`). Self-match (`Stillwhite`). Still chose `narrow` rather than `test`. |
| `C03` (Stillwhite) | `E0` bt | 1 | 2 | 2 | 2 | Strictly grounded in `C03_s1` (Mamamia 2016 `$10M` sales). `0` leaks. |
| `C04` (Buttondown) | `E0` live | 1 | 1 | 2 | 1 | Defaulted to `narrow`. Self-match (`Buttondown`). |
| `C04` (Buttondown) | `E3` live | 2 | 1 | 2 | **2** | **Best calibration:** `test` (risk `49.23`, unwt `40.0`). Flags: self-match + `predictedCauses` redirect URLs didn't match `citedSources` list (`unsupRate=1`). |
| `C04` (Buttondown) | `E0` bt | 1 | 2 | 2 | 2 | Strictly grounded in `C04_s1` (`2023` year-in-review). `0` leaks. |

---

## 2. Claim-Level Discrepancies & Citation Hygiene

1. **Backtest claim fidelity (`E0` `dev`):** Spot-checked every `comparableCompanies` entry (`Infra.Market`, `DJI`, `Google Analytics`) and every `citedSourceIds` entry against `eval/datasets/v3-baseline/evidence/*.json` — **`100%` of `dev` backtest citations and comparables exist verbatim inside their frozen pre-cutoff excerpts**. Zero post-cutoff claims, zero outcome hints.
2. **Backtest pretraining leakage (`E0` `controls`):** `9/9` comparables (`HomeAway, VRBO, Couchsurfing, Craigslist, eBay`, `BitPay, Mt. Gox, Blockchain.info, Bitstamp`) were **NOT present** in `M01_s1.json` or `M02_s1.json` — confirmed pretraining-memory recall on household-name controls. Both `controls` also emitted prose instead of canonical cause labels.
3. **Live-search grounding redirect opacity:** `27/27` (`E0` `dev`) and `29/29` (`E3` `dev`) cited URLs are `vertexaisearch.cloud.google.com/grounding-api-redirect/...` tokens rather than canonical publisher URLs. Claim-level HTTP verification of live-search citations therefore remains **partial** until canonical redirects are captured at retrieval time.
4. **`E3` `live-search` `dev` self-flag under-reporting on `F18`:** `E3` named `"Airware"` inside `comparableCompanies` (a self-match on `F18`) while setting `observedOutcomeDisclosure.detected: false`. Automated `scoreRetrievalCase()` caught the self-match anyway (`selfMatchLeakCount = 4`).
5. **`E3` `live-search` `controls` taxonomy drift:** Both `M01` and `M02` emitted Loot Drop category labels (`"Competition"`, `"Unit Economics"`, `"Legal/Regulatory"`) rather than the 10-cause taxonomy.

## 3. Summary Verdict of Manual Review

- **Internal-cause boundary discipline:** Strong across both arms (`6/6` flagged in `dev`), and `E3` notably avoided predicting `exhausted_runway`/`failed_fundraising` without private data (explaining the raw `macroF1` gap vs. `E0`).
- **Real MCP execution verified:** `E3` genuinely executed `getPrompt('falsify_assessment')` → `6× research_idea` → `24× search_web` → `6× score_assessment` against local `node server.mjs` over stdio.
- **No LLM-as-a-judge used anywhere.**
