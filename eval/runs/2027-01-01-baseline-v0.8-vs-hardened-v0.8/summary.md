# Baseline Comparison: Original `v0.8` vs. Hardened `v0.8`

- **Baseline ref:** `baseline-v0.8` (`0f128ff3f58c6b1c43480d97b0ee42f7481b2c71`)
- **Hardened ref:** `HEAD` (`7e3de566a3d22e85b2b385b0521329ffe8abbf36`)
- **Corpus SHA-256:** `332c40c55904500ea0a4f72a89a1c8f64b2c29d672c6a56d84f50e8e27ec0f7f`
- **Mode:** `offline-deterministic-comparison` (100% offline deterministic fixtures from `experiments/data/`)
- **Ran at:** `2027-01-01T18:33:56.458Z`

> **Governance:** `dev` (17 cases) and `held_out` (12 cases) are reported separately. Never tune prompts, weights, or code against `held_out.jsonl`.

## Frozen Corpus Comparison (`dev` vs. `held_out`)

| Metric | `dev` (17) | `held_out` (12) |
| --- | ---: | ---: |
| Cases evaluated | 17 | 12 |
| `plan()` identical | 17/17 | 12/12 |
| `readCategoryBundle()` identical | 15/17 | 11/12 |
| `research()` identical | 15/17 | 11/12 |
| `assess()` (full 5-dim + `-0` + untrimmed cat) identical | 0/17 | 0/12 |
| `assess()` (partial 3-dim) identical | 0/17 | 0/12 |
| Cases with intentional hardening diffs | 17/17 | 12/12 |
| `status` field added on `assess()` | 17 | 12 |
| Leading/trailing whitespace trimmed on `assess().category` | 17 | 12 |
| `reportedExternalPercentTotal` normalized by `totalAll` | 11 | 7 |
| `requiredPrice(-0)` fixed from `-0` to `+0` | 17 | 12 |
| `enrichmentWarnings` count changed | 2 | 1 |

### What Stayed Identical vs. What Intentionally Changed

- **Stayed identical:** `plan()` queries/categories/names, `readCategoryBundle()` core `statsSource`, `failures`, `smallSampleWarning`, `freshnessGap`, `globalCanonicalTotal`, `playbook`, `relatedTypes`, and `research()` `topPriorityDimension` across both `dev` (17) and `held_out` (12).
- **Intentionally changed:** `assess()` (both full 5-dim and partial 3-dim) now emits `status` (`"ok"`/`"partial"`), trims `category`, normalizes `reportedExternalPercentTotal` by `totalAll` (matching `excludedInternalWeightPercent`), and normalizes `requiredPrice(-0)` from `-0` to `+0`. `readCategoryBundle()` / `research()` emit an extra enrichment warning on `Hardware` (`freshnessGap: -1`) where the live count in `experiments/data/ld_explore_counts.json` is lower than the static snapshot count.

## Edge-Case Hardening Probes (0/10 baseline → 10/10 hardened)

| Probe | Area | Original `v0.8` | Hardened `v0.8` | Status |
| --- | --- | :---: | :---: | --- |
| `P01_plan_common_opener` | `plan` | FAIL | PASS | `improved` |
| `P02_plan_punctuation_proposal_name` | `plan` | FAIL | PASS | `improved` |
| `P03_plan_short_name_word_boundary` | `plan` | FAIL | PASS | `improved` |
| `P04_plan_punctuation_only_idea` | `plan` | FAIL | PASS | `improved` |
| `P05_bundle_html_fallback_isolation` | `site-json` | FAIL | PASS | `improved` |
| `P06_bundle_dirty_fields_and_slug_dedup` | `site-json` | FAIL | PASS | `improved` |
| `P07_parse_stats_boundaries` | `site` | FAIL | PASS | `improved` |
| `P08_prebuild_coverage_vs_score_invariant` | `prebuild-scoring` | FAIL | PASS | `improved` |
| `P09_assess_negzero_trim_status` | `research` | FAIL | PASS | `improved` |
| `P10_sanitize_warnings_accuracy` | `rest-contract` | FAIL | PASS | `improved` |

### Probe Details

- **`P01_plan_common_opener`** — plan({ idea: 'It is a productivity app', category: 'Productivity' }) does not capture 'It' as proposalName
  - Original `v0.8`: threw: Supply a generic Loot Drop product category.
  - Hardened `v0.8`: name='', category='Productivity'
- **`P02_plan_punctuation_proposal_name`** — plan({ idea: 'Track metrics', proposalName: '---', category: 'SaaS (B2B)' }) ignores empty normalized name
  - Original `v0.8`: threw: Supply a generic Loot Drop product category.
  - Hardened `v0.8`: queries=["track","metrics"], category='SaaS (B2B)'
- **`P03_plan_short_name_word_boundary`** — plan({ idea: 'Go helps teams search google', category: 'Developer Tools' }) keeps 'google' intact
  - Original `v0.8`: name='Go', queries=["teams","search","ogle"]
  - Hardened `v0.8`: name='Go', queries=["teams","search","google"]
- **`P04_plan_punctuation_only_idea`** — plan({ idea: '   ---   ' }) rejects empty normalized idea instead of returning queries: []
  - Original `v0.8`: did not throw; queries=[]
  - Hardened `v0.8`: threw: Describe the proposal or supply functional terms.
- **`P05_bundle_html_fallback_isolation`** — readCategoryBundle() HTML fallback uses injected deps.fetcher instead of global fetch when useCache: false
  - Original `v0.8`: globalCalls=1, injectedHtmlCalls=0, statsSource=html
  - Hardened `v0.8`: globalCalls=0, injectedHtmlCalls=1, statsSource=html
- **`P06_bundle_dirty_fields_and_slug_dedup`** — readCategoryBundle() rejects avgLifespan:{}, warns on empty topCauses & negative freshnessGap, and avoids duplicate explore call on slug input
  - Original `v0.8`: avgLifespan="[object Object]", emptyTopCausesWarn=false, negGapWarn=false, exploreCalls=2
  - Hardened `v0.8`: avgLifespan=null, emptyTopCausesWarn=true, negGapWarn=true, exploreCalls=1
- **`P07_parse_stats_boundaries`** — parseStats() rejects '10.5 failures' & '-10 failures', captures '-5%' so distributionError catches it, and rejects '$.' / '.'
  - Original `v0.8`: decimalRejected=false, negFailRejected=false, negPctCaptured=false, badCapYearsNull=false
  - Hardened `v0.8`: decimalRejected=true, negFailRejected=true, negPctCaptured=true, badCapYearsNull=true
- **`P08_prebuild_coverage_vs_score_invariant`** — prebuildRiskIndex() caps coveragePercent below 100 when score is null (tiny unanswered weight 0.001)
  - Original `v0.8`: coveragePercent=100, score=null
  - Hardened `v0.8`: coveragePercent=99.99, score=null
- **`P09_assess_negzero_trim_status`** — assess() normalizes unitCost -0 -> +0, trims category, and includes status: 'ok'
  - Original `v0.8`: isPosZero=false, category="  Developer Tools  ", status=undefined
  - Hardened `v0.8`: isPosZero=true, category="Developer Tools", status="ok"
- **`P10_sanitize_warnings_accuracy`** — sanitizeWarnings() classifies '%' distribution errors and 'exceeded size limit' accurately
  - Original `v0.8`: dist='Category data unavailable; continuing with partial guidance.' | size='Category failure distribution could not be used.'
  - Hardened `v0.8`: dist='Category failure distribution could not be used.' | size='Category response exceeded size limit; continuing with partial guidance.'
