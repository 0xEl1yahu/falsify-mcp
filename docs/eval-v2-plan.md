# Falsify Evaluation Suite v2 • Simplified Execution Plan

> **Status:** Phase 1 Complete (PRs #5–#15); **Phase 2 Simplified Plan Pending Approval (Do Not Execute Until Approved).**
>
> **Guiding Principle:** Establish the baseline, measure the weaknesses, and let the evidence determine what we build next.

**Design spec:** [eval-v2-design.md](eval-v2-design.md) · **Governance:** [AGENTS.md](../AGENTS.md)

The objective of Phase 2 is to **establish a meaningful, uncontaminated baseline comparing native web search against the current Falsify workflow** — not to build a general-purpose evaluation platform. We reuse existing code in `eval/`, freeze the backend completely, keep zero new dependencies, defer DeepEval/extra tracing/full experiment matrix builds, and let the initial baseline decide what deserves engineering investment next.

### Hard Constraints (Frozen for Phase 2)

- **Backend frozen:** Zero changes to `src/`, `prompt.md`, production scoring, research logic, Loot Drop integration, MCP tools, or REST endpoints. MCP and REST continue sharing the exact same domain implementation. **Document backend weaknesses discovered during evaluation; do not fix them immediately.**
- **No new dependencies & no LLM-as-a-judge:** Root `package.json` stays untouched. Zero DeepEval, zero new tracing, zero SQLite/TUI reporting infrastructure. `npm test` stays 100% offline.
- **Immutable history:** Never modify `baseline-v0.8` (`0f128ff3f58c6b1c43480d97b0ee42f7481b2c71`), `experiments/`, `eval/datasets/v2/`, or `eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8/`.
- **Research methodology preserved:** Retain the **110-case target** (`54` dev / `36` held-out / `20` controls), independent 10-cause taxonomy, evidence requirements, opaque universal blinding, fail-closed frozen-snapshot temporal isolation, entity-level splits, and separate memorisation controls. Never weaken evaluation criteria to hide limitations.

---

## 1. Current State & Seed Dataset Eligibility Audit

All 11 Phase 1 PRs (`#5`–`#15`) are merged, leaving existing reusable infrastructure in place:
- **Schemas & validator:** `eval/schema/case.schema.json`, `eval/schema/run-metadata.schema.json`, `eval/schema/validate.ts` (Zod, `normalizeEntityName()`, `validateCorpusSplits()`, CLI).
- **Scorers:** `eval/scorers/{retrieval,attribution,temporal,manifest}.ts` (`P@K`, `R@K`, `nDCG@K`, `macroF1`, `unsupportedAttributionRate`, `filterBacktestSources`, `checkTemporalLeakage`, `buildManifest`/`verifyManifest`).
- **Runners & tests:** `eval/runners/{types,provenance,run-experiment,compare-baseline}.ts`, `tests/eval/{eval-regression,schema,scorers,runners}.test.ts` (`52/52` offline tests passing).
- **Immutable Phase 1 baseline diff:** `eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8/` (`10/10` probes improved, `0` regressions — **synthetic deterministic engine comparison**, *not* a genuine model-based benchmark).

### Eligibility Audit of `eval/datasets/v2/` (29 Cases)

| Subset | Count | Cases | Current Status in `v2/` | Baseline Role |
| --- | ---: | --- | --- | --- |
| **Verified-cause failures (`dev`)** | **4** | `F08` (Oico), `F09` (Neverland), `F12` (Fetchr), `F18` (Airware) | Causes present (`founder_stated`/`founder_postmortem`), **0 source URLs, 0 cutoffs** | **Priority 1:** source-verify & snapshot for initial `dev` baseline |
| **Active/profitable controls (`dev`)** | **3** | `C01` (Plausible), `C03` (Stillwhite), `C04` (Buttondown) | Active/profitable notes, **0 source URLs, 0 cutoffs** | **Priority 1:** source-verify for initial `dev` baseline |
| **Verified-cause failures (`held_out`)** | **2** | `F15` (Balanced), `F23` (TAXA) | Causes present (`founder_stated`), **0 source URLs, 0 cutoffs** | Source-verify & freeze in `held_out` *(do not tune or run yet)* |
| **Active/growing controls (`held_out`)** | **2** | `C02` (Tally), `C05` (Polar) | Active/growing notes, **0 source URLs, 0 cutoffs** | Source-verify & freeze in `held_out` *(do not tune or run yet)* |
| **Acquired (non-failure)** | **2** | `F06` (Elucify, `dev`), `F14` (Fello, `held_out`) | Reclassify out of `F*`; missing distressed/successful evidence | **Ineligible** for initial failure baseline |
| **Disputed outcome** | **1** | `F24` (CrowdMed, `held_out`) | Unconfirmed 2024 acquisition claim vs. offline Oct 2023 | **Quarantined / ineligible** |
| **Status-only shutdowns** | **15** | `dev`: `F01, F02, F04, F10, F13, F16, F19, F20, F22`; `held_out`: `F03, F05, F07, F11, F17, F21` | No verified primary failure cause (`F20` notes insolvency court filing) | **Ineligible** for failure-attribution accuracy; expand only after source verification |
| **Memorisation controls** | **0** | `controls.jsonl` is empty (`0/20`) | None migrated yet | Add a small isolated verified starter set (4–6 cases) if readily sourced; expand to 20 post-baseline |

**Honest takeaway:** **0 of 29 cases** are immediately backtest-eligible without adding source URLs and `assessment_cutoff` dates. Up to **7 `dev` cases** (`F08, F09, F12, F18, C01, C03, C04`) are **candidates** with substantive founder-stated/active evidence worth verifying first to establish a real initial baseline — not 7 guaranteed eligible cases. Report the actual verified sample without forcing inclusion of any candidate that fails source verification.

---

## 2. Simplified Phase 2 Execution Plan (3 PRs to First Genuine Baseline)

```text
PR-1: Minimum Isolation & Provenance Fixes (reuse eval/runners + scorers + schema)
  │
  ▼
PR-2: Source-Verify Eligible Baseline Cohort (eval/datasets/v3-baseline/; v2 stays immutable)
  │
  ▼
PR-3: First Genuine Baseline Run — Native Web Search (E0) vs. Current Falsify (E3)
      (dev + isolated controls; plain JSON + concise Markdown + human claim check)
  │
  ▼
[STOP & REVIEW WITH OWNER]
  Let baseline findings determine:
    1. Whether Falsify helps vs. trails native web search
    2. Which cohorts to prioritize while expanding toward 110 cases
    3. Which hypotheses (E1/E2/E4/E5–E7) and backend fixes actually merit PRs
```

---

### `PR-1` — Minimum Isolation & Provenance Fixes

- **Objective & justification:** Close the verified contamination and leakage bugs in existing `eval/` code so the very first baseline run obeys `AGENTS.md` §5 invariants (opaque blinding, fail-closed temporal provenance, independent `E0` baseline, self-match exclusion, and snapshot hashing).
- **Existing code reused:**
  - `eval/schema/validate.ts` (`EvalCaseSchema`, `ManifestSchema`, `RunMetadataSchema`, `normalizeEntityName`)
  - `eval/schema/run-metadata.schema.json`
  - `eval/scorers/{retrieval,temporal,manifest}.ts`
  - `eval/runners/{types,provenance,run-experiment}.ts`
  - `tests/eval/{schema,scorers,runners}.test.ts`
- **Minimum necessary implementation:**
  1. **Universal opaque blinding** (`eval/runners/run-experiment.ts`): strip all answer-key & evaluator fields (`id`, `legacy_id`, `company`, `outcome`, `causes`, `externally_observable_signals`, `internal_only_signals`, `comparable_companies`, `changed_conditions`, `split`, `evidence_gaps`, `notes`) in **both** `backtest` and `live-search`, exposing only an opaque `case_ref` (e.g., `case_001`) + `{ category, idea_blinded }` (+ `assessment_cutoff` and frozen pre-cutoff evidence items in `backtest`).
  2. **Fail-closed temporal & Loot Drop isolation** (`eval/runners/run-experiment.ts`, `eval/scorers/temporal.ts`):
     - Reject `assessment_cutoff: null` in `backtest`.
     - Verify `searchResults` and cited sources strictly against the frozen pre-cutoff evidence snapshot (never trust provider-supplied `available_at_cutoff`/`reveals_outcome`/`published_at` alone; unknown/unapproved sources fail closed).
     - Fix `citationValidity()` to validate against `allowedSources` in `backtest` and return simple counts for `broken_url`, `unmatched_source`, `temporal_leak`, `outcome_leak`.
     - In `backtest`, exclude Loot Drop bundles whose `staticSnapshotDate` is missing, invalid, or `> assessment_cutoff` (`categoryData = null`, `statsSource = null`, `lootDropExcludedReason` set; never synthesise stats or claim lift).
  3. **Self-match exclusion & `E0` independence** (`eval/scorers/retrieval.ts`, `eval/runners/run-experiment.ts`): add optional `targetCompany` to exclude self-matches (`0` credit, count leaks); do **not** call Falsify `plan()` in `E0`; require `confirmHeldOutMilestone: true` before executing `split: 'held_out'`.
  4. **Minimal provenance hash fields** (`eval/schema/run-metadata.schema.json`, `eval/schema/validate.ts` `ManifestSchema`, `eval/scorers/manifest.ts`, `eval/runners/provenance.ts`): add `evidence_snapshot_sha256` (required 64-hex in `backtest`, nullable in `live-search`) and optional `lootdrop_snapshot_sha256` (nullable) for **new** runs only; verify `changelog_ref` when `repoRoot` is present.
  5. **Update existing tests** (`tests/eval/{schema,scorers,runners}.test.ts`): use temporary frozen evidence fixtures for `backtest` tests without modifying `eval/datasets/v2/`.
- **Explicit acceptance criteria:**
  - Adversarial tests prove no answer-key fields or raw IDs (`F*`/`C*`/`A*`) reach `hostProvider` or `searchProvider` in either `backtest` or `live-search`.
  - Spoofed provider temporal flags on unknown/unapproved sources fail closed in `backtest`.
  - Missing/post-cutoff Loot Drop snapshots are excluded in `backtest` (`categoryData === null`, never counted as valid scored results).
  - Self-matches score `0` retrieval credit and increment `selfMatchLeakCount`.
  - `E0` calls neither `plan()` nor `lootDropReader`; `held_out` throws without `confirmHeldOutMilestone: true`.
  - `ManifestSchema` and `RunMetadataSchema` validate `evidence_snapshot_sha256`; existing `eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8/` remains untouched.
  - `npm run format:check && npm run lint && npm test` green (offline).
- **Dependencies:** None (branches off `main` post-`PR #15`).
- **Exclusions:** No `src/` or `prompt.md` edits; no `grade-sheet.schema.json`; no `prebuild.ts`/`rebuild.ts`/`operational.ts` frameworks; no `E5`–`E7`; no DeepEval; no new dependencies.

---

### `PR-2` — Evidenced Baseline Cohort (`eval/datasets/v3-baseline/`)

- **Objective & justification:** Produce a small, **genuinely evidenced, benchmark-eligible** subset from the existing 29 cases so we can measure Falsify immediately without blocking on full 110-case curation. Keep `eval/datasets/v2/` immutable.
- **Existing code reused:** `eval/datasets/v2/{dev,held_out}.jsonl` (read-only seed), `eval/schema/validate.ts`, `eval/scorers/manifest.ts` (`buildManifest`/`verifyManifest`).
- **Minimum necessary implementation:**
  1. Source-verify the **up to 7 candidate `dev` cases** (`F08, F09, F12, F18, C01, C03, C04`) with real `url`, `published_at`, `retrieved_at`, `available_at_cutoff`, `reveals_outcome`, `assessment_cutoff`, `comparable_companies` (where verifiable), `externally_observable_signals`, `internal_only_signals`, and non-empty `source_ids` on every high-confidence cause. **Exclude any candidate that cannot be verified with primary/established sources rather than forcing inclusion**, and report the actual verified count (`n_eligible` / `n_excluded`).
  2. Save frozen pre-cutoff evidence excerpts under `eval/datasets/v3-baseline/evidence/` and hash them into `manifest.json` (`evidence_snapshot_sha256`).
  3. Source-verify the **up to 4 candidate `held_out` cases** (`F15, F23, C02, C05`) and keep them strictly frozen (do **not** inspect for tuning or run in `PR-3`).
  4. If readily source-verified, include **4–6 isolated memorisation controls** (e.g., 2–3 iconic winners + 2–3 infamous failures) in `controls.jsonl`, reported separately. Do not hold up `PR-2` if a specific control lacks clean pre-cutoff sources.
  5. Add concise `eval/datasets/v3-baseline/ELIGIBILITY.md` recording every case's eligibility decision (incl. any dropped candidates from the 7 `dev` / 4 `held_out` pools, plus why `15` status-only, `F06`/`F14`, and `F24` are excluded from the initial baseline) and noting the **small-sample caveat** (actual verified `dev` count out of `90` core target; `0`–`6` of `20` controls).
- **Explicit acceptance criteria:**
  - `node eval/schema/validate.ts eval/datasets/v3-baseline` exits `0` with verified `manifest.json` and `evidence_snapshot_sha256`.
  - Zero cross-split entity overlap across `dev.jsonl`, `held_out.jsonl`, and `controls.jsonl`.
  - `100%` of included cases have `assessment_cutoff !== null`, `>= 1` frozen pre-cutoff non-outcome evidence item, and `0` high-confidence causes with empty `source_ids`.
  - Zero fabricated URLs, dates, cutoffs, or causes; `eval/datasets/v2/` completely untouched.
- **Dependencies:** `PR-1` merged.
- **Exclusions:** Does **not** attempt all 110 cases yet (post-baseline expansion continues toward 110 under `eval/datasets/v3/`); zero `src/` edits; zero changes to `eval/datasets/v2/`.

---

### `PR-3` — First Genuine Baseline Run (`E0` Native Web Search vs. `E3` Current Falsify)

- **Objective & justification:** Answer the core product question first: **does the current Falsify workflow outperform plain native web search on real, blinded, evidenced cases under equivalent conditions?** Clearly distinguish genuine model-based runs from the synthetic `baseline-v0.8-vs-hardened-v0.8` engine test.
- **Existing code reused:** `eval/runners/run-experiment.ts`, `eval/runners/provenance.ts`, `eval/scorers/{retrieval,attribution,temporal}.ts`, existing `prompt.md` (read-only), `eval/rubrics/v2/{metrics,grading}.md`.
- **Minimum necessary implementation:**
  1. Run **genuine model-based** evaluations with a single pinned model + concrete `model.release` (identical search budget & opaque dataset-side blinding rules across both arms; **no offline fixture substitution**):
     - **`live-search` (primary comparable pair on verified `dev` cases + isolated `controls` if present):**
       - **`E0` (native web search):** plain baseline prompt, no `plan()`, no Loot Drop, no Falsify MCP tools.
       - **`E3` (actual Falsify MCP workflow):** **must exercise the real existing Falsify MCP server** (`createFalsifyServer()` / `falsify_assessment` prompt → `research_idea` tool → host web search → `score_assessment` tool) with pinned `retrieved_at` — **not** a separately re-implemented approximation inside `eval/runners/`. *(Because live web results can legitimately surface historical outcomes, record any outcome disclosure observed via web search as a diagnostic rather than failing a zero-outcome-leakage gate; dataset-side answer-key blinding still applies strictly.)*
     - **`backtest` (strictly frozen pre-cutoff snapshots on verified `dev` cases + isolated `controls`):**
       - Run **`E0`** against `eval/datasets/v3-baseline/evidence/` with **strict zero temporal/outcome leakage**.
       - Record **`E3`** as **ineligible** wherever verified pre-cutoff Loot Drop snapshots do not exist (`lootdrop_snapshot_sha256: null`, `n_excluded` reported explicitly — zero synthesised historical stats, zero claimed lift). **Explicitly label `E0` `backtest` alone as an incomplete historical comparison — it cannot establish Falsify's predictive advantage without matched pre-cutoff Falsify/Loot Drop snapshots.**
  2. Save straightforward, reproducible artifacts under `eval/runs/YYYY-MM-DD-baseline-<exp>-<mode>-dev/` (and separate `*-control/`):
     - `metadata.json` (valid `RunMetadataSchema` incl. `evidence_snapshot_sha256`, `lootdrop_snapshot_sha256`, pinned `model.release`, git SHAs, `corpus_sha256`)
     - `results.json` (raw per-case outputs, wall-clock latency, and token/cost counts where measurable)
     - `metrics.json` (deterministic `P@5`, `R@5`, `nDCG@5`, `Macro F1` on failed cases, `unsupported attribution rate`, `citation validity` breakdown, `internalNullRate`, abstention counts, latency, cost)
     - `summary.md` (concise side-by-side `E0` vs. `E3` comparison, **explicitly recording:** genuine vs. synthetic label, actual verified sample size & limitations, `E0`-only backtest warning where Loot Drop snapshots are unavailable, and observed backend weaknesses **without fixing them yet**)
     - `review.md` (concise human-completed evidence check per [eval/rubrics/v2/grading.md](../eval/rubrics/v2/grading.md) verifying factual claims, cited excerpts, abstention, and assessment quality — **zero LLM-as-a-judge**).
  3. Update `eval/runs/README.md` with exact reproduction steps and the genuine-vs-synthetic distinction.
- **Explicit acceptance criteria:**
  - Genuine pinned-model outputs recorded separately for `E0` and `E3` (`live-search`, with **`E3` invoking the actual Falsify MCP server tools/prompt rather than a runner-side approximation**) plus `E0` (`backtest`), with `E3` `backtest` clearly marked ineligible and `E0` `backtest` explicitly labeled **insufficient by itself to establish Falsify's predictive advantage** where historical Loot Drop snapshots are absent.
  - Every **new** `metadata.json` passes `RunMetadataSchema.parse()`. Existing `2027-01-01-baseline-v0.8-vs-hardened-v0.8/` untouched.
  - **`backtest`:** `0` temporal leaks and `0` outcome leaks strictly enforced. **`live-search`:** `0` ground-truth/raw-ID leaks into provider inputs; web-retrieved historical outcome disclosures are logged as diagnostics rather than mislabeled as `backtest` contamination. Across both modes: `0` self-match retrieval hits.
  - `review.md` documents claim-level evidence checks, abstention, assessment quality, latency, and cost (or explicitly marks unavailable provider metrics `null` — never `0` or `1.0`).
  - `controls` (if included) reported in a dedicated isolated section, never mixed into `dev` scores.
  - `held_out.jsonl` remains untouched.
  - Actual verified sample size (not assumed `n = 7`), small-sample limitations, and discovered backend weaknesses are documented explicitly; **zero `src/` fixes included**.
- **Dependencies:** `PR-2` merged.
- **Exclusions:** No `E1`, `E2`, `E4`, `E5`–`E7` runs yet; no `held_out` run; no DeepEval; no custom TUI/SQLite/dashboard; no `src/` edits; no new dependencies.

---

## 3. Post-Baseline Evidence-Driven Roadmap (Not Pre-Built)

Only **after** reviewing `PR-3` results with the project owner do we pick the next PRs:

1. **Expand `eval/datasets/v3/` toward 110 cases** (`54` dev / `36` held-out across 9 cohorts + `20` household-name controls), prioritizing cohorts where `PR-3` exposed weak discrimination or missing coverage. *(Stop for owner approval if strict evidence gating falls short of 110 cases before freezing.)*
2. **Targeted ablations from the design matrix (hypotheses, not a mandatory backlog):** e.g., run `E1`/`E2` only if `E3` differs meaningfully from `E0` and we need to separate prompt lift from Loot Drop lift; run `E4` only if `E3`'s weighting looks suspicious; defer `E5`–`E7` until sample size justifies them.
3. **Dedicated benchmark scorers (`prebuild.ts`, `rebuild.ts`, `operational.ts`, `grade-sheet.schema.json`):** build only if manual `review.md` grading becomes a real bottleneck at larger sample sizes (e.g., 30–110 cases).
4. **Backend fixes (only after approval):** address weaknesses measured in `PR-3` (plus existing §9 residuals like `mcp.ts` warning sanitization, `telemetry.ts` arrays, `rate-limit.ts` burst/concurrency limits) under a separate backend milestone.

---

## 4. Reconciliation Against [eval-v2-design.md](eval-v2-design.md)

No requirement from the design specification is silently dropped. Every item is marked as **Phase 1 Done**, **Phase 2 Baseline (`PR-1`–`PR-3`)**, or **Deferred (with explicit trigger)**:

| Req ID | Design Requirement ([eval-v2-design.md](eval-v2-design.md)) | Status / Plan Mapping | Reason / Trigger if Deferred |
| --- | --- | --- | --- |
| **R1.1** | §1 Separate 5 outcomes from 10 canonical causes | **Phase 1 Done** (`#8`) | Retained. |
| **R1.2** | §1 Multi-label causes w/ role, confidence, `source_ids` | **Phase 1 Done** (`#8`) | Retained. |
| **R2.1** | §2 Pre-run frozen rubrics & thresholds | **Phase 1 Done** (`#8`) | Retained (`eval/rubrics/v2/`). |
| **R2.2** | §2 Benchmark 1 (`P@5`, `R@5`, `nDCG@5`, `0` self-matches) | **`PR-1` + `PR-3`** *(graded `0`–`3` sheet deferred)* | Self-match exclusion + binary scoring now; graded `0`–`3` relevance sheet automated later when corpus scales. |
| **R2.3** | §2 Benchmark 2 (`Macro F1` on failed cases, `unsupported attribution rate`) | **`PR-1` + `PR-3`** *(extra stratifications deferred)* | Core `Macro F1` + `unsupported attribution rate` + manual `review.md` check now; automated high-conf/primary stratifications deferred until corpus expands. |
| **R2.4** | §2 Benchmark 3: Pre-build assessment | **`PR-3` (manual `review.md`)**; automated `prebuild.ts` **Deferred** | Evaluated honestly via human `review.md` in `PR-3`; automate only once manual review bottlenecks at scale. |
| **R2.5** | §2 Benchmark 4: Rebuild assessment | **Deferred** (post-baseline) | Requires curated `changed_conditions` across failed cases; add alongside `v3` expansion after baseline proves core pre-build value. |
| **R2.6** | §2 Cross-cutting (`abstention`, `citation validity`, `latency`, `cost`, `reproducibility`) | **`PR-1` + `PR-3`** *(automated `operational.ts` & multi-run `k>=3` deferred)* | Capture citation breakdown, abstention, latency, and cost directly in `PR-3` (`null` where unmeasurable); automate percentiles & multi-run `k>=3` reproducibility post-baseline. |
| **R3.1** | §3 Core 90-case corpus (54 dev / 36 held-out) | **`PR-2` (verified eligible subset)** → **Expand post-baseline** | Target 110 retained; initial baseline runs on the actually verified eligible subset (up to `7` `dev` candidates, no forced inclusion) rather than blocking on full 90. |
| **R3.2** | §3 20 memorisation controls (12 dev / 8 held-out) | **`PR-2` (4–6 starter if verifiable)** → **Expand to 20 post-baseline** | Keep controls strictly isolated; finish full 20 during `v3` expansion. |
| **R3.3** | §3 Evidence-gated inclusion & entity-level split isolation | **Phase 1 Done** (`#8`, `#9`) + **`PR-2`** | Retained. |
| **R4.1** | §4 Source metadata, `assessment_cutoff`, frozen snapshots | **`PR-2`** (eligible subset) → **Expand post-baseline** | Full provenance + `evidence_snapshot_sha256` required on every case entering `PR-3`. |
| **R4.2** | §4 Opaque universal blinding & fail-closed temporal isolation | **`PR-1`** | Required before the very first genuine baseline run. |
| **R4.3** | §4 No hardcoded `expected_verdict` | **Phase 1 Done** (`#8`) | Retained. |
| **R5.1** | §5 Experiment matrix `E0`–`E4` | **`PR-3`: `E0` vs. `E3` first**; `E1, E2, E4` **Deferred** | Treat matrix as hypotheses; run ablations only after `E0` vs. `E3` shows a signal worth decomposing. |
| **R5.2** | §5 Experiments `E5`–`E7` | **Deferred** (post-baseline) | Small sample (`n=7`–`29`) cannot support empirical weight fitting (`E7`) or justify ranking changes (`E5`/`E6`) yet. |
| **R6.1** | §6 Run metadata & provenance (new runs only) | **`PR-1` + `PR-3`** | `evidence_snapshot_sha256` & `lootdrop_snapshot_sha256` added for new runs; existing Phase 1 artifact untouched. |
| **R7.1** | §7 Storage, versioning & ownership | **Phase 1 Done** (`#5`, `#8`–`#10`, `#15`) | `experiments/`, `v2/`, and Phase 1 comparison run stay immutable. |
| **R8.1** | §8 DeepEval TypeScript Beta | **Deferred** (spike completed) | Isolated spike verified `deepeval@0.9.26` adds 234 deps, 15 audit alerts, Node 24 req for SQLite, `skipped → success: true` mismatch, and saves only ~200 LOC of runner/reporting glue for non-LLM evals. Revisit only if LLM-as-a-judge / `deepeval inspect` TUI / AI-SDK tracing is later approved. |
| **R9.1** | §9.2 Telemetry arrays vs. counts delta | **Deferred** (backend frozen) | Zero `src/` changes in Phase 2; log for post-baseline backend review. |
| **R9.2–R9.4, R9.6** | §9.1/§9.3 Loot Drop, eval-v1, domain fixes, baseline tag | **Phase 1 Done** (`#5`, `#7`, `#11`, `#12`, `#15`) | Retained untouched. |
| **R9.5** | §9.1/§9.3 MCP warning parity, `rate-limit.ts`, concurrency cap | **Deferred** (backend frozen) | Zero `src/` changes in Phase 2; document alongside any issues discovered in `PR-3`. |

---

## 5. Independent Verification Contract (Kept Lightweight)

Each of `PR-1`, `PR-2`, and `PR-3` still gets one fresh-context adversarial checker before merge verifying:
1. **Scope & backend freeze:** zero changes to `src/`, `prompt.md`, `package.json`, `experiments/`, `eval/datasets/v2/`, or `eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8/`.
2. **Isolation & honesty:** opaque blinding, fail-closed temporal/snapshot checks, genuine vs. synthetic labeling, `null` for missing/ineligible metrics, and honest small-sample caveats.
3. **Offline checks:** `npm run format:check && npm run lint && npm test && npm run changelog:check` passing.
4. **Traceability:** report each PR's touched requirements as `complete`, `partial`, `missing`, or `deferred` (passing CI alone never declares an initiative complete).
