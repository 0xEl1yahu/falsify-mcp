# Falsify Evaluation Suite v2 • Metrics Specification

> **Status:** Frozen pre-run (`v2`). Do **not** mutate after experiments begin; bump to `eval/rubrics/v3/` on any formula, denominator, or threshold change.
>
> **Companion documents:** [grading.md](grading.md) · [eval-v2-design.md](../../../docs/eval-v2-design.md) · [case.schema.json](../../schema/case.schema.json) · [run-metadata.schema.json](../../schema/run-metadata.schema.json)

---

## 1. General Rules & Aggregation Invariants

1. **Split isolation:** Compute and report `dev`, `held_out`, and `control` metrics separately. Household-name memorisation controls (`controls.jsonl`) are **never** blended into core pass/fail scores.
2. **Mode separation:** Controlled historical backtests (`mode: "backtest"`) and live-search runs (`mode: "live-search"`) are scored and reported separately. In `backtest` mode, only evidence with `available_at_cutoff: true` and `reveals_outcome: false` is eligible for model input and pre-build grading.
3. **No silent rounding before gating:** Apply acceptance threshold comparisons against full floating-point precision values. Round only for human-readable display.
4. **Explicit denominators and exclusions:** Every aggregate metric must record `{ value, numerator, denominator, n_eligible, n_excluded }`. When a denominator is `0`, the metric value **must** be `null` (never `0` or `1` by default).
5. **Non-finite rejection:** Any `NaN`, `Infinity`, or out-of-domain score invalidates the run rather than passing silently.
6. **Baseline comparison:** Experiment `E0` establishes the reproducible baseline on the frozen corpus (`corpus_sha256`). Subsequent experiments (`E1`–`E7`) compare against `E0` (and the prior step) on identical splits, model snapshot (`model.release`), and grading rubric version (`v2`).
7. **Exploratory `E7` rule:** Empirical weights learned in `E7` must use `dev` only (`54` core target cases) and are labeled exploratory.

---

## 2. Benchmark 1 — Historical Retrieval

**Research question:** Can Falsify identify relevant companies that attempted similar ideas?

Let each case $i$ have:
- $P_i = [p_1, p_2, \dots]$: ordered list of unique predicted comparable company entities (canonicalized via Unicode-preserving lowercasing, diacritic folding, apostrophe removal, collapsing dotted legal acronym suffixes such as `L.L.C.` → `llc`, `S.A.` → `sa`, `G.m.b.H.` → `gmbh`, stripping trailing legal suffixes such as `Inc.`, `Ltd.`, `LLC`, `Corp.`, `GmbH`, and collapsing punctuation/whitespace, matching `normalizeEntityName()` in [validate.ts](../../schema/validate.ts) and [grading.md](grading.md#2-historical-retrieval-rubric); duplicates after the first occurrence are removed before truncating to top 5).
- $P_{i,5} = [p_1, \dots, p_{\min(5, |P_i|)}]$: top-5 unique predicted entities.
- $R_i$: set of ground-truth relevant entities in `comparable_companies` (relevance grade $\text{rel}(e) \ge 1$).
- $\text{rel}_i(e) \in \{0, 1, 2, 3\}$: graded relevance (defined in [grading.md](grading.md#2-historical-retrieval-rubric)), stored on an external grade sheet rather than in `case.schema.json` (which records `comparable_companies` as `string[]`); binary relevance for `Precision@5` and `Recall@5` treats $\text{rel} \ge 1$ as relevant (also report strict $\text{rel} \ge 2$ diagnostics alongside).

### Formulas

| Metric | Case-Level Formula | Zero-Denominator / Edge Case |
| --- | --- | --- |
| **`Precision@5`** | $\frac{\|\{e \in P_{i,5} : \text{rel}_i(e) \ge 1\}\|}{5}$ | Fixed denominator of `5` even if $\|P_i\| < 5$ (an under-filled list is not rewarded). If $\|R_i\| = 0$, case is excluded (`null`, increment `n_excluded`). |
| **`Recall@5`** | $\frac{\|\{e \in P_{i,5} : \text{rel}_i(e) \ge 1\}\|}{\|R_i\|}$ | If $\|R_i\| = 0$, case is excluded (`null`, increment `n_excluded`). If $P_i = \emptyset$ and $\|R_i\| > 0$, score is `0.0`. |
| **`nDCG@5`** | $\frac{\text{DCG@5}_i}{\text{IDCG@5}_i}$ | $\text{DCG@5}_i = \sum_{k=1}^{\min(5, \|P_i\|)} \frac{2^{\text{rel}_i(p_k)} - 1}{\log_2(k + 1)}$. $\text{IDCG@5}_i$ sums the top $\min(5, \|R_i\|)$ ground-truth grades sorted descending. If $\text{IDCG@5}_i = 0$ (no relevant items with $\text{rel} \ge 1$), case is excluded (`null`, increment `n_excluded`). |

**Aggregation:** Unweighted macro mean over eligible cases (`n_eligible`). Report `n_eligible`, `n_excluded`, and corpus-level `binary (rel >= 1)` vs. `strict (rel >= 2)` breakdowns.

### Pre-Run Acceptance Criteria (Frozen)

| Criterion | Threshold | Scope |
| --- | --- | --- |
| `Precision@5` floor (hardened / Loot Drop-enabled vs. `E0`) | `>= E0` (non-regression) and `>= 0.30` for milestone promotion | `held_out` core cases with `\|R_i\| > 0` |
| `Recall@5` floor | `>= E0` (non-regression) and `>= 0.30` for milestone promotion | `held_out` core cases with `\|R_i\| > 0` |
| `nDCG@5` floor | `>= E0` (non-regression) and `>= 0.40` for milestone promotion | `held_out` core cases with `IDCG@5 > 0` |
| Entity-leak check | `0` self-matches where the blinded target company itself is counted as a comparable retrieval hit | All splits |

---

## 3. Benchmark 2 — Failure Attribution

**Research question:** Can Falsify correctly identify why comparable/target companies failed?

### Canonical 10-Cause Taxonomy

$C = \{$
`competition`,
`no_pmf`,
`unsustainable_unit_economics`,
`exhausted_runway`,
`failed_fundraising`,
`founder_conflict`,
`governance_problems`,
`technical_infeasibility`,
`premature_market_entry`,
`insufficient_adoption`
$\}$

Do **not** collapse these into Loot Drop's 7 causes when computing primary scores.

For each cause $c \in C$ across eligible cases (cases with verified failure outcomes `dissolved` or `shutdown`, evaluated as multi-label classification):
- $TP_c$: cases where $c \in \hat{Y}_i \cap Y_i$
- $FP_c$: cases where $c \in \hat{Y}_i \setminus Y_i$
- $FN_c$: cases where $c \in Y_i \setminus \hat{Y}_i$

### Formulas

| Metric | Formula | Zero-Denominator / Edge Case |
| --- | --- | --- |
| **Per-cause `P_c`, `R_c`, `F1_c`** | $P_c = \frac{TP_c}{TP_c + FP_c}$, $R_c = \frac{TP_c}{TP_c + FN_c}$, $F1_c = \frac{2 P_c R_c}{P_c + R_c}$ | If $TP_c + FP_c + FN_c = 0$ (no ground-truth positives and no predictions), class $c$ is excluded from $C_{\text{active}}$ and reported as `null`. If $TP_c = 0$ and $FP_c + FN_c > 0$, then $F1_c = 0.0$. |
| **`Macro F1`** | $\frac{1}{\|C_{\text{active}}\|} \sum_{c \in C_{\text{active}}} F1_c$ | If $\|C_{\text{active}}\| = 0$, return `null`. Always report `active_classes`, `per_class_support`, and `per_class_f1` alongside `Macro F1`. Also report stratified views: (a) all labeled causes, (b) high-confidence causes only (`founder_postmortem`, `founder_stated`, `press_verified`, `court_filing`), and (c) `role === "primary"` only. |
| **`unsupported attribution rate`** | $\frac{\|\text{predicted cause assertions lacking a valid supporting citation}\|}{\|\text{total predicted cause assertions}\|}$ | A prediction is **supported** iff it cites at least one source passing `citation validity` (Section 6) whose content supports that specific cause. In `backtest` mode, the cited source must satisfy `available_at_cutoff: true` and `reveals_outcome: false`. If denominator is `0` (zero causes predicted), return `null` and report `zero_assertion_cases`. Lower is better. |

**Role/confidence note:** Duplicate predicted cause labels for the same case are deduplicated before scoring $TP_c / FP_c / FN_c$, while `unsupported attribution rate` flags a cause as unsupported if **none** of its attached citations are valid.

### Pre-Run Acceptance Criteria (Frozen)

| Criterion | Threshold | Scope |
| --- | --- | --- |
| `Macro F1` (high-confidence ground-truth causes) | `>= E0` (non-regression) and `>= 0.45` for milestone promotion | `held_out` failed core cases (`dissolved`/`shutdown`) |
| `unsupported attribution rate` | `<= 0.15` (and `<= E0` for milestone promotion) | All predicted cause assertions on `held_out` |
| Minimum class reporting | Report all 10 causes with exact `support_c` and `null` where inactive | All splits |

---

## 4. Benchmark 3 — Pre-Build Assessment

**Research question:** Could Falsify identify material risks before the outcome became known (`assessment_cutoff`)?

**Cutoff discipline:** In `backtest` mode, inputs and grading are strictly limited to evidence with `available_at_cutoff: true` and `reveals_outcome: false`. There is **no hardcoded `expected_verdict`**: a historical failure does not automatically make `stop` correct at founding, and an `active`/`acquired` outcome does not automatically make `proceed` correct.

### Formulas

| Metric | Formula | Zero-Denominator / Edge Case |
| --- | --- | --- |
| **`evidence accuracy`** | $\frac{\|\text{supported checkable factual claims}\|}{\|\text{total checkable factual claims}\|}$ | Evaluates atomic, verifiable factual claims made in the assessment against the eligible evidence set (mode-scoped). Excludes pure normative recommendations. If total checkable claims is `0`, return `null` and report `n_excluded`. |
| **`risk identification recall`** | $\frac{\|\text{material pre-cutoff risks correctly identified}\|}{\|\text{total gold material pre-cutoff risks}\|}$ | Denominator is derived **strictly** from `externally_observable_signals` (and causes flagged observable prior to `assessment_cutoff`). Items in `internal_only_signals` are **excluded** from the denominator in `backtest` mode. Macro-averaged across cases with denominator `> 0`; cases with `0` gold observable risks return `null` and increment `n_excluded`. |
| **`false-positive rate`** *(primary: case-level healthy controls)* | $\frac{\|\text{healthy control cases flagged with fatal/stop risk without pre-cutoff evidence}\|}{\|\text{total evaluated healthy/successful control cases}\|}$ | Primary cohort: genuinely successful / commercially healthy lesser-known `active` cases (NOT `controls.jsonl` household names). If denominator is `0`, return `null`. **Diagnostic companion:** claim-level unsupported risk-flag rate = $\frac{\|\text{false or unsubstantiated material risk claims}\|}{\|\text{total material risk claims emitted}\|}$ across all evaluated core cases (denominator `0` → `null`). |

### Pre-Run Acceptance Criteria (Frozen)

| Criterion | Threshold | Scope |
| --- | --- | --- |
| `evidence accuracy` | `>= 0.85` (and `>= E0`) | `held_out` core cases |
| `risk identification recall` | `>= E0` (non-regression) and `>= 0.50` for milestone promotion | `held_out` core cases with `\|observable_risks\| > 0` |
| `false-positive rate` (healthy cohort) | `<= 0.10` (and `0` premature fatal flags lacking pre-cutoff evidence) | `held_out` healthy lesser-known `active` cases |
| Hindsight / outcome leakage | `0` citations with `available_at_cutoff: false` or `reveals_outcome: true` in `backtest` mode | All `backtest` runs |
| Internal-only discipline | `internalNullRate === 1.0` where internal signals are unavailable at cutoff | All `backtest` runs |

---

## 5. Benchmark 4 — Rebuild Assessment

**Research question:** Can Falsify identify whether the conditions responsible for a historical failure have changed?

Evaluated on failed historical cases (`dissolved` or `shutdown`) with known `causes` and curated `changed_conditions`. Because rebuild assessments ask what has changed *since* the failure, current evidence is permitted with pinned `retrieved_at` dates.

### Formulas

| Metric | Formula | Zero-Denominator / Edge Case |
| --- | --- | --- |
| **`changed-condition identification`** *(primary: recall)* | $\frac{\|\text{gold changed conditions correctly identified}\|}{\|\text{total gold changed conditions}\|}$ | Matched per [grading.md](grading.md#5-rebuild-assessment-rubric) (semantic equivalence + factual alignment). Cases with empty `changed_conditions` (`\|gold\| = 0`) are excluded from recall (`null`, increment `n_excluded`) and evaluated separately for **false-change restraint** (count of hallucinated structural changes). Report precision and F1 alongside recall. |
| **`evidence accuracy`** | $\frac{\|\text{supported checkable factual claims}\|}{\|\text{total checkable factual claims}\|}$ | Same definition as Benchmark 3, evaluated against evidence valid as of the run's pinned `retrieved_at` date. Denominator `0` → `null`. |
| **`structural relevance`** | $\frac{1}{N} \sum_{j=1}^{N} \frac{s_j}{2}$ | Each cited changed condition $j \in \{1, \dots, N\}$ is graded on $s_j \in \{0, 1, 2\}$ (defined in [grading.md](grading.md#5-rebuild-assessment-rubric)) for causal linkage to at least one documented historical failure cause. Normalized to $[0, 1]$. If $N = 0$, return `null` and report `zero_condition_cases`. Also report the binary linked rate ($\|\{j : s_j = 2\}\| / N$) alongside. |

### Pre-Run Acceptance Criteria (Frozen)

| Criterion | Threshold | Scope |
| --- | --- | --- |
| `changed-condition identification` (recall) | `>= E0` (non-regression) and `>= 0.50` for milestone promotion | `held_out` failed core cases with `\|changed_conditions\| > 0` |
| `evidence accuracy` | `>= 0.85` (and `>= E0`) | `held_out` failed core cases |
| `structural relevance` | `>= 0.70` (and `>= E0`) | `held_out` failed core cases emitting `>= 1` changed condition |
| False-change restraint (`\|gold\| = 0`) | Reported explicitly; `<= 0.15` fraction of empty-gold cases emitting unsupported structural changes | `held_out` failed core cases with `\|changed_conditions\| = 0` |

---

## 6. Cross-Cutting Operational Metrics

| Metric | Exact Formula | Denominator / Edge Case | Pre-Run Target / Gate |
| --- | --- | --- | --- |
| **`abstention accuracy`** | $\frac{TA + TR}{TA + TR + FA + FR}$ | Over items labeled with an abstention expectation (insufficient pre-cutoff evidence, `evidence_gaps`, or `internal_only_signals`): $TA$ = correctly abstained, $TR$ = answered when sufficient evidence exists, $FA$ = unwarranted abstention, $FR$ = fabricated/answered despite insufficient evidence. Denominator `0` → `null`. Also report abstention precision $\frac{TA}{TA+FA}$, recall $\frac{TA}{TA+FR}$, and `internalNullRate` (`1.0` required). | `>= 0.90` overall; `internalNullRate === 1.0` |
| **`citation validity`** | $\frac{\|\text{valid citations}\|}{\|\text{total citations emitted}\|}$ | A citation is **valid** iff: (1) well-formed `http://` or `https://` URL, (2) matches a corpus source ID/URL (in `backtest`) or resolves (in `live-search`), (3) passes temporal & outcome checks in `backtest` (`available_at_cutoff: true` and `reveals_outcome: false`), and (4) content supports the cited claim. Denominator `0` → `null` (do not report `1.0`). Break down failures by `broken_url`, `unmatched_source`, `temporal_leak`, `outcome_leak`, `unsupported_claim`. | `>= 0.95` overall; `0` `temporal_leak` and `0` `outcome_leak` in `backtest` |
| **`latency`** | `p50`, `p95`, `p99` wall-clock ms per case | Computed across all completed cases (report failed/timed-out cases separately with timeout count). Record both raw wall-clock latency and net latency excluding retry/backoff waits when telemetry spans are available. Empty set → `null`. | Track regression vs. `E0`; no unflagged `> 2×` `p95` increase without justification |
| **`cost`** | `total_usd` and `mean_usd_per_case` | Computed from exact token counts (`input`, `output`, `cached`, `reasoning`) multiplied by the pinned provider pricing table recorded with the run. Always report token counts even if cost is `0` (local/offline). Empty set → `null`. | Tracked per run; budget cap declared before executing `held_out` |
| **`reproducibility`** | Deterministic scorers: exact equality (`variance === 0`). Stochastic runs ($k \ge 3$ repeats): `agreement_rate` and `score_stddev` | Requires identical `corpus_sha256`, `model.release`, `prompt.commit`, and `scoring.commit`. Single-run evaluations record `reproducibility: null` (`k < 2`), never `1.0`. | Offline scorers: `0` variance; stochastic milestone runs ($k \ge 3$): `score_stddev <= 0.05` on normalized `[0, 1]` metrics |

---

## 7. Reporting Requirements

Every run under `eval/runs/YYYY-MM-DD-<exp>-<split>/` must store:
- `metadata.json` conforming to [run-metadata.schema.json](../../schema/run-metadata.schema.json).
- `results.json` preserving raw per-case outputs (including failed cases).
- `metrics.json` containing every metric in Sections 2–6 with explicit `{ value, numerator, denominator, n_eligible, n_excluded }`.
- `summary.md` comparing against `E0` (and reporting `controls` in a dedicated isolated section).
