# Falsify Evaluation Suite v2 & Hardening • Multi-PR Plan

> **Status:** Phase 1 Complete (PRs #5–#15); **Phase 2 Revised Plan Pending Final Review (Do Not Execute Until Approved).**

**Design spec:** [eval-v2-design.md](eval-v2-design.md)

No new dependencies, no DeepEval / LLM-as-a-judge, and every PR keeps `npm test` 100% offline. PRs are stacked via GitHub base branches and merged automatically only after independent adversarial verification (covering both implementation quality and design/deliverable completeness) + CI pass.

### Resolved Phase 2 Decisions

| Decision | Resolution |
| --- | --- |
| **Dataset versioning** | Preserve `eval/datasets/v2/` as the immutable 29-case seed corpus (`corpus_sha256: 332c40c55904500ea0a4f72a89a1c8f64b2c29d672c6a56d84f50e8e27ec0f7f`). Build the full 110-case evidence-gated corpus under `eval/datasets/v3/`. |
| **Schema extensions** | Approved (`primary_cohort`, `acquisition_outcome`, `control_split`, `memorisation_markers`), strictly within the evaluation layer (`eval/schema/case.schema.json` and `eval/schema/validate.ts`; zero `src/` schema changes). |
| **Loot Drop cutoff policy** | Enforce **fail-closed** historical evidence isolation. Scrubbing company names and emitting warnings is insufficient. In `mode: "backtest"`, post-cutoff Loot Drop statistics (missing/invalid `staticSnapshotDate` or `staticSnapshotDate > evalCase.assessment_cutoff`, plus any post-cutoff live enrichments such as `liveCount`/`freshnessGap`) **must be excluded** (`categoryData = null`, `statsSource = null`, explicit `lootDropExcludedReason`, increment `n_excluded`, never counted as a valid scored observation). **Never synthesise historical statistics from current data.** Current Loot Drop data is evaluated only in `mode: "live-search"` (with pinned `retrieved_at`) or in `backtest` strictly where verified pre-cutoff archived snapshots exist. |
| **Scope constraints** | Zero changes to `src/`, `prompt.md`, backend scoring, or retrieval methods. Zero new dependencies (`package.json` untouched). Zero LLM-as-a-judge / DeepEval. `npm test` remains 100% offline. |
| **Execution order & deferrals** | Waves 4–7 approved through **`PR-K1`** (pending final review). **`E5`–`E7` (`PR-K2`) are explicitly deferred** until `E0`–`E4` baseline results are reviewed. Minor `src/` §9 residuals (MCP warning sanitization, `lootdrop.bundle` `softFailures[]`/`truncatedFields[]` arrays, rate-limit/concurrency limits) and DeepEval (§8) remain explicitly deferred outside Phase 2. |

---

## 1. Baseline Preservation (Before Any Hardening)

`PR-A`, `PR-E1`, and `PR-E2` changed observable system behavior. Two versions remain runnable and comparable in evaluation:

| Version | Git Reference | Purpose |
| --- | --- | --- |
| **Original `v0.8`** | Tag `baseline-v0.8` (`0f128ff3f58c6b1c43480d97b0ee42f7481b2c71`, cut from `main` immediately after Wave 0 docs merge, *before* `PR-A`) | Unmodified baseline before hardening |
| **Hardened `v0.8`** | Commit after `PR-A` + `PR-E1` + `PR-E2` (and `PR-E3` telemetry wiring) | Measures whether correctness & reliability fixes improved or degraded assessment quality |

Never move or delete `baseline-v0.8`. `PR-G` delivered an explicit deterministic comparison run of **Original `v0.8`** vs. **Hardened `v0.8`** against the frozen `eval/datasets/v2/` corpus SHA-256 (`eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8/`).

---

## 2. Phase 1 Dependency Waves (Completed: PRs #5–#15)

```text
Wave 0 (merged: PR #5, tag baseline-v0.8 @ 0f128ff3f58c6b1c43480d97b0ee42f7481b2c71)
  └─ PR-0: Merge feature/ai-design docs & AGENTS.md → main
           Cut immutable tag `baseline-v0.8` from resulting main

Wave 1 (merged: PRs #6, #7, #8, #11)
  ├─ PR-A: Loot Drop Client Hardening             [PR #11 — 44e5aa5]
  ├─ PR-B: Eval v1 Gate Bugfixes                  [PR #7  — 2ad9613]
  ├─ PR-C: Eval v2 Rubrics, Schema & Zod Validator[PR #8  — 77fafde]
  └─ PR-D: Opt-In JSONL Telemetry Emitter         [PR #6  — 237f1c1]

Wave 2 (merged: PRs #9, #10, #12, #13, #14)
  ├─ PR-E1: Domain, Scoring & Privacy Fixes       [PR #12 — 99b031b]
  ├─ PR-E2: Transport Security & MCP/REST Parity  [PR #13 — 26fe753]
  ├─ PR-E3: Wire 5 Telemetry Spans                [PR #14 — 46cabb1]
  ├─ PR-F1: Eval v2 Deterministic Scorers         [PR #10 — 7c37422]
  └─ PR-F2: Evidence-Gated Eval v2 Seed Corpus    [PR #9  — 7bba166]

Wave 3 (merged: PR #15)
  └─ PR-G: Eval v2 Runners (E0–E4 + baseline-v0.8 vs. hardened-v0.8)
                                                  [PR #15 — 901481d]
```

---

## 3. Phase 1 PR Scope & File Ownership (Completed Record)

| PR | Branch | Merged PR / SHA | Scope | Owned Files |
| --- | --- | --- | --- | --- |
| **PR-0** | `feature/ai-design` | `#5` (`4d83eba`) + tag `baseline-v0.8` (`0f128ff`) | Merge design docs, eval v2 spec, plan, and updated `AGENTS.md` Engineering Principles into `main`. Tag `baseline-v0.8` on `main`. | Existing `feature/ai-design` commits + `docs/eval-v2-plan.md` *(exclude unstaged `README.md` link)* |
| **PR-A** | `feat/lootdrop-hardening` | `#11` (`44e5aa5`) | HTML fallback respects `deps.fetcher`/`deps.useCache`; in-flight dedup on `getArticles`/`getDatabaseStats`/`getExploreCount`; bounded monotonic TTL cache + normalized keys; `parseStats` regex fixes; string caps & `avgLifespan` guard; cancel non-2xx/3xx `res.body` + fatal UTF-8. | `src/loot-drop/site.ts`, `src/loot-drop/site-json.ts`, `tests/unit/site-json.test.ts`, `tests/unit/core.test.ts` |
| **PR-B** | `fix/eval-v1-gate` | `#7` (`2ad9613`) | Fix `evaluateRegression()` false passes: reject `NaN`/`Infinity`/out-of-range coverage & `judgeAlignment`; reject duplicate/unknown IDs; require `REGRESSION_SLICE` completeness; prevent vacuous `internalNullRate: 1`; catch duplicate readiness entries; compare thresholds **before** rounding; distinguish `statsUnavailable`. | `tests/eval/eval-regression.ts`, `tests/eval/eval-regression.test.ts` |
| **PR-C** | `feat/eval-v2-rubrics-schema` | `#8` (`77fafde`) | Freeze v2 taxonomy, per-cause schema, temporal-contamination source metadata, run-provenance schema, grading rubrics, and executable Zod validator with unit tests. | `eval/rubrics/v2/metrics.md`, `eval/rubrics/v2/grading.md`, `eval/schema/case.schema.json`, `eval/schema/run-metadata.schema.json`, `eval/schema/validate.ts`, `tests/eval/schema.test.ts` |
| **PR-D** | `feat/telemetry-emitter` | `#6` (`237f1c1`) | Zero-dependency opt-in JSONL telemetry (`FALSIFY_TRACE_FILE`, off by default) with allowlisted fields and safe error handling. | `src/domain/telemetry.ts`, `tests/unit/telemetry.test.ts` |
| **PR-E1** | `fix/domain-scoring-privacy` | `#12` (`99b031b`) | `plan()` implicit-name & empty-`norm` bugs; single `SMALL_SAMPLE_THRESHOLD`; `research()`/`assess()` trim & `status` parity; `assess()` privacy note / `proposalName` guard; `sanitizeWarnings()` dead branch & `enrichmentWarnings` separation; `coveragePercent: 100` vs `score: null` and normalized-base consistency; invoke `plan()` once in REST; `unitCost: -0`. | `src/domain/research.ts`, `src/domain/prebuild-scoring.ts`, `src/domain/scoring.ts`, `src/domain/schemas.ts`, `src/rest/contract.ts`, `tests/unit/rest-contract.test.ts`, `tests/unit/prebuild-scoring.test.ts` |
| **PR-E2** | `fix/transport-security-parity` | `#13` (`26fe753`) | `/mcp` strict `content-type`/`content-encoding`/fatal UTF-8/rate-limit/error envelope/`413` drain + `connection: 'close'`; `server.ts` empty `Origin:`/`Host` validation & `cache-control: no-store`; `rest.ts` `charset` quote parsing & `415` `connection: 'close'`; `createDedupeReader` slug key + wiring in `server.ts`; abort upstream fetches on disconnect. | `src/server.ts`, `src/rest/rest.ts`, `src/mcp/mcp.ts`, `tests/api/rest-http.test.ts`, `tests/integration/sdk.test.ts` |
| **PR-E3** | `feat/telemetry-wiring` | `#14` (`46cabb1`) | Wire all 5 JSONL spans (`transport.request`, `domain.plan`, `lootdrop.bundle`, `lootdrop.html_fallback`, `domain.assess`). | `src/loot-drop/site.ts`, `src/loot-drop/site-json.ts`, `src/domain/research.ts`, `src/rest/rest.ts`, `src/mcp/mcp.ts`, `src/server.ts`, `tests/unit/telemetry.test.ts`, `tests/api/rest-http.test.ts` |
| **PR-F1** | `feat/eval-v2-scorers` | `#10` (`7c37422`) | Deterministic metric calculators (`Precision@5`, `Recall@5`, `nDCG@5`, `Macro F1`, `unsupported attribution rate`, `citation validity`, temporal-filter checker, SHA-256 manifest builder) + unit tests. | `eval/scorers/*.ts`, `tests/eval/scorers.test.ts` |
| **PR-F2** | `data/eval-v2-seed-corpus` | `#9` (`7bba166`) | Migrate existing 29 legacy cases into v2 Zod-validated seed schema (explicitly flagging missing sources/`assessment_cutoff`), entity-level split across `dev.jsonl` (17), `held_out.jsonl` (12), `controls.jsonl` (0), `manifest.json`. *(Frozen as immutable seed; full 110-case corpus moved to Phase 2 `eval/datasets/v3/`.)* | `eval/datasets/v2/*` |
| **PR-G** | `feat/eval-v2-runners` | `#15` (`901481d`) | Offline `E0`–`E4` harness + deterministic comparison run of Original `v0.8` (`baseline-v0.8`) vs. Hardened `v0.8`. *(Isolation gaps, missing CLI/actual `E0`–`E4` runs, and Benchmarks 3–4 addressed in Phase 2 below.)* | `eval/runners/*.ts`, `eval/runs/README.md`, `eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8/*`, `tests/eval/runners.test.ts` |

---

## 4. Independent Adversarial Verification Contract

Every PR gets a dedicated adversarial checker subagent with **zero dependency on the builder's account of what works**. Before any PR is opened/merged, the checker must independently verify **both implementation quality and design/deliverable completeness**:

1. **Inspect the implementation directly against the original design spec and approved plan** (verify requirements, acceptance criteria, and invariants from code, data, and artifacts — never from the builder's summary or PR description).
2. **Write or execute independent adversarial tests** covering edge cases, boundary conditions, malformed inputs, ground-truth/temporal isolation leaks, fail-closed cutoff behavior, privacy leaks, and error paths.
3. **Audit `git diff` for out-of-scope changes** (confirm only the PR's declared owned files were touched, zero `src/`/prompt/backend drift during Phase 2, no unrelated formatting churn, no new dependencies, and `eval/datasets/v2/` + `experiments/` remain immutable).
4. **Verify MCP/REST parity** wherever domain, schema, warning, error, or transport behavior is affected (`N/A` for strictly eval-layer Phase 2 PRs).
5. **Verify design traceability & distinguish completeness dimensions** explicitly:
   - **Schema validity:** JSON/Zod schemas and manifests parse and validate cleanly.
   - **Test coverage:** offline unit and adversarial tests exercise core logic and failure paths.
   - **Implementation correctness:** code enforces fail-closed invariants, exact formulas, and isolation boundaries without silent bypasses.
   - **Deliverable completeness:** actual artifacts exist and meet quantitative targets (e.g., real 110-case dataset records with audited source URLs, real `E0`–`E4` run artifacts conforming to `RunMetadataSchema`), with any evidence-gated shortfall honestly documented rather than hidden.
6. **Report all unresolved findings before merge** (any unresolved High or Medium finding blocks auto-merge until fixed and re-verified).

---

## 5. Orchestrator Execution Playbook (Multi-Agent Ready)

### 5.1 Execution Order & Hard Gates

| Step | Action | Entry Gate | Exit Gate |
| --- | --- | --- | --- |
| **Phase 1 (Waves 0–3)** | Completed (`PR #5`–`#15`). Tag `baseline-v0.8` pushed at `0f128ff`. | — | All 11 Phase 1 PRs merged; `eval/datasets/v2/` frozen |
| **Wave 4 (`PR-H1`)** | Evaluation isolation hardening, fail-closed Loot Drop cutoff exclusion, self-match/entity-leak detection, `E0` independence, `held_out` guard, eval-only schema extensions. | Owner approval of revised plan & updated `AGENTS.md` | Checker `VERDICT: PASS` + `DESIGN_TRACEABILITY` + CI green → merge `PR-H1` |
| **Wave 5 (`PR-I1` → `PR-I2` → `PR-I3`)** | Build 110-case evidence-gated corpus under `eval/datasets/v3/` (preserving `v2` immutable). | `PR-H1` merged | Each PR verified with real URL audit in `SOURCES_AUDIT.md`; `validate.ts eval/datasets/v3` exits `0`; zero cross-split entity overlap; manifest frozen (or exact evidence-gated shortfall recorded) |
| **Wave 6 (`PR-J1`)** | Complete Benchmarks 3 & 4, cross-cutting operational scorers, standardized metric envelopes, pre-rounding gating, and isolated `controls` reporting. *(Can run in parallel with Wave 5 once `PR-H1` merges.)* | `PR-H1` merged | Every formula/edge case in `eval/rubrics/v2/metrics.md` §§1–7 verified offline; checker `VERDICT: PASS` |
| **Wave 7 (`PR-K1`)** | Executable `E0`–`E4` runner CLI, adapters, and first reproducible `E0`–`E4` baseline runs on frozen `eval/datasets/v3/` `dev` + isolated `controls` (`control_split: "dev"`). `held_out` run gated on explicit owner sign-off after `dev` review. | `PR-I3` and `PR-J1` merged | All committed `metadata.json` pass `RunMetadataSchema`; `0` temporal/outcome/self-match leaks; `internalNullRate === 1.0`; `DESIGN_TRACEABILITY` audit classifies all Phase 2 requirements |

### 5.2 Subagent Brief Contract (Pass Verbatim, Zero Implicit Context)

Every **Builder** subagent brief must specify:
- `pr_id`, `branch`, `base_ref` (exact branch/tag SHA)
- `owned_files` (exact allowlist) and `forbidden_files` (everything else, including `src/`, `prompt.md`, `package.json`, `eval/datasets/v2/*`, `experiments/*`, `tests/scaffold/*`, `README.md` unstaged edit if present, and `CHANGELOG.md`/`PROMPT_CHANGELOG.md` except via `npm run changelog`)
- `scope`, `deliverables`, `acceptance_criteria`, and `verification_method` copied from Section 7
- `verification`: `npm run format:check && npm run lint && npm test` (note Node 22 quoted test globs from `AGENTS.md`)
- `constraints`: zero new dependencies, 100% offline tests, explicit `.ts` imports, no LLM-as-a-judge / DeepEval, no synthesised historical Loot Drop statistics

Every **Independent Adversarial Checker** subagent brief must be launched in a **fresh context** (do **not** forward the builder's prose summary — pass only the relevant design spec section, approved plan section, `base_ref`, and PR diff/branch) and must return:

```text
VERDICT: PASS | BLOCKED
SCOPE_CHECK: OK | OUT_OF_SCOPE (<file list>)
PARITY_CHECK: N/A | PASS | FAIL (<details>)
TESTS_EXECUTED: <exact commands + pass/fail counts>
DESIGN_TRACEABILITY:
  - <REQ-ID>: COMPLETE | PARTIAL | MISSING | DEFERRED — <evidence from code/data/artifacts>
COMPLETENESS_CHECK:
  - Schema validity: <status + evidence>
  - Test coverage: <status + evidence>
  - Implementation correctness: <status + evidence>
  - Deliverable completeness: <status + evidence>
FINDINGS:
  - [HIGH|MEDIUM|LOW] <file>:<line> — <concrete repro + expected vs actual>
```

### 5.3 Orchestrator Stop & Escalation Rules

- **Stop immediately** and escalate to the owner if: a PR requires changes to `src/`, `prompt.md`, backend scoring/retrieval, a new dependency, a CI/workflow change, a mutation to `baseline-v0.8` or `eval/datasets/v2/` or frozen `eval/datasets/v3/`, a material narrowing of an approved design requirement, or a checker reports `BLOCKED` twice on the same finding.
- **No completion claim from CI alone:** passing CI and merging every planned PR is **never** sufficient to declare Phase 2 complete without a passing `DESIGN_TRACEABILITY` audit classifying every requirement (`complete`, `partial`, `missing`, or `deferred`) against actual delivered code, data, and artifacts.
- **Auto-merge policy:** merge only with `gh pr merge <num> --merge` (per `AGENTS.md`) after `VERDICT: PASS`, `DESIGN_TRACEABILITY` check, **and** all required GitHub checks report green.
- **No silent edits:** never touch unrelated working-tree files (`README.md` unstaged edit if present), and always run `npm run changelog` + commit `chore(changelog): update generated changelogs` before pushing.

---

## 6. Requirements Traceability Matrix (Design vs. Phase 1 vs. Phase 2)

Every requirement from [eval-v2-design.md](eval-v2-design.md) (§§1–9) is mapped below to Phase 1 completion status (verified against actual code/artifacts) and its Phase 2 target PR or explicit deferral.

| Req ID | Design Requirement ([eval-v2-design.md](eval-v2-design.md)) | Phase 1 Task & PR | Phase 1 Status (Verified) | Phase 2 Target PR / Disposition | Deliverable, Acceptance Criterion & Verification Method |
| --- | --- | --- | --- | --- | --- |
| **R1.1** | §1 Separate 5 company outcomes from 10 canonical failure causes (no 7-cause collapse) | `PR-C` (`#8`, `77fafde`) | **Complete** | Retain (`PR-H1` preserves) | `OUTCOMES` (5) & `CAUSE_LABELS` (10) enforced in `eval/schema/case.schema.json` & `validate.ts`. Verified by `tests/eval/schema.test.ts`. |
| **R1.2** | §1 Multi-label causes with per-cause `role`, `confidence`, and `source_ids` | `PR-C` (`#8`, `77fafde`) | **Complete** | Retain (`PR-H1` preserves) | `CauseSchema` + `.superRefine()` enforce unique labels, valid `source_ids`, and high-confidence source requirement. Verified by `tests/eval/schema.test.ts`. |
| **R2.1** | §2 Freeze grading rubrics & acceptance thresholds pre-run | `PR-C` (`#8`, `77fafde`) | **Complete** | Retain (`eval/rubrics/v2/` frozen) | Metrics & rubrics frozen in `eval/rubrics/v2/metrics.md` and `grading.md` for all 4 benchmarks + cross-cutting metrics. |
| **R2.2** | §2 Benchmark 1: Historical retrieval (`P@5`, `R@5`, `nDCG@5`, strict `rel>=2`, `0` self-matches) | `PR-F1` (`#10`), `PR-G` (`#15`) | **Partial** — missing self-match exclusion, graded relevance sheet ingestion, and metric envelope | `PR-H1` (self-match), `PR-J1` (graded sheet + envelope) | Exclude normalized matches to `evalCase.company` (`0` credit, increment `selfMatchLeakCount`); support `0`–`3` graded relevance sheet; emit `{ value, numerator, denominator, n_eligible, n_excluded }`. Verified by adversarial tests in `tests/eval/scorers.test.ts` & `runners.test.ts`. |
| **R2.3** | §2 Benchmark 2: Failure attribution (`Macro F1` stratified all/high-conf/primary on failed cases; `unsupported attribution rate`) | `PR-F1` (`#10`), `PR-G` (`#15`) | **Partial** — runner scores all outcomes (not just `dissolved`/`shutdown`), omits stratifications, rounds before gating | `PR-J1` | Restrict `Macro F1` to `dissolved`/`shutdown`; emit `all`, `high_confidence`, and `primary_only` stratifications; gate on unrounded floats; verify citation validity & claim-level support flag. Verified by `tests/eval/scorers.test.ts` & `runners.test.ts`. |
| **R2.4** | §2 Benchmark 3: Pre-build assessment (`evidence accuracy`, `risk identification recall`, `false-positive rate`, `internalNullRate === 1.0`) | `PR-C` rubric only (omitted from `PR-F1`/`PR-G`) | **Missing** — zero scorer or runner code | `PR-J1` | New `eval/scorers/prebuild.ts` computing `evidence accuracy`, `risk identification recall` (strictly `externally_observable_signals` denominator in `backtest`), healthy-cohort `false-positive rate` (never `controls.jsonl`), unsupported risk-flag diagnostic, and `internalNullRate`. Verified by offline unit + edge-case tests in `tests/eval/scorers.test.ts`. |
| **R2.5** | §2 Benchmark 4: Rebuild assessment (`changed-condition identification`, `evidence accuracy`, `structural relevance`, false-change restraint) | `PR-C` rubric only (omitted from `PR-F1`/`PR-G`) | **Missing** — zero scorer or runner code | `PR-J1` | New `eval/scorers/rebuild.ts` computing recall/precision/F1, empty-gold false-change restraint (`|gold| === 0`), `evidence accuracy`, normalized `structural relevance` (`mean(s_j / 2)`), and binary linked rate (`s_j === 2`). Verified by `tests/eval/scorers.test.ts`. |
| **R2.6** | §2 Cross-cutting metrics (`abstention accuracy`, `citation validity` w/ 5-way breakdown, `latency`, `cost`, `reproducibility`) | `PR-F1` (`#10`), `PR-G` (`#15`) | **Partial** — only basic `citationValidity` (missing cutoff/outcome check & 5-way breakdown); other 4 missing | `PR-H1` (5-way `citationValidity`), `PR-J1` (other 4 metrics) | Mode-aware `citationValidity` breaking down `broken_url`, `unmatched_source`, `temporal_leak`, `outcome_leak`, `unsupported_claim`; new `eval/scorers/operational.ts` implementing `abstention accuracy`, `latency` (`p50`/`p95`/`p99`), `cost` (tokens + pinned pricing), `reproducibility` (`null` when `k < 2`), and `null` on zero denominator. Verified by `tests/eval/scorers.test.ts` & `runners.test.ts`. |
| **R3.1** | §3 Core 90-case corpus (9 cohorts × 10; 54 dev / 36 held-out), incl. 10 genuinely successful lesser-known & distressed/successful acquired flag | `PR-F2` (`#9`, `7bba166`) | **Partial** — only 29-case metadata-empty seed (`17` dev / `12` held-out); `F06`/`F14` not reclassified; `0` in 5 cause cohorts | `PR-H1` (schema fields), `PR-I1` (backfill 29), `PR-I2` (expand to 90) | Concrete deliverable under `eval/datasets/v3/{dev,held_out}.jsonl` + `SOURCES_AUDIT.md`. Target `54` dev / `36` held-out across all 9 cohorts with `0` household names in core splits; any evidence-gated cohort shortfall documented explicitly and classified `partial` rather than relaxing standards. Verified by `validate.ts eval/datasets/v3` + independent source audit. |
| **R3.2** | §3 20 household-name memorisation controls (12 dev / 8 held-out), isolated reporting | `PR-F2` (`#9`, `7bba166`) | **Missing** — `controls.jsonl` is 0 bytes (`0/20`); no `control_split` field; no isolated summary section | `PR-H1` (`control_split` & `memorisation_markers`), `PR-I3` (20 controls), `PR-J1` (isolated reporting) | Concrete deliverable `eval/datasets/v3/controls.jsonl` with `12` `control_split: "dev"` + `8` `control_split: "held_out"` (balanced winners/IPOs vs. infamous failures), `memorisation_markers`, zero overlap with core splits, and dedicated isolated `controls` + `memorisation_signal` section in `metrics.json`/`summary.md`. Verified by `validate.ts` & `tests/eval/schema.test.ts`. |
| **R3.3** | §3 Evidence-gated inclusion & entity-level split isolation | `PR-C` (`#8`), `PR-F2` (`#9`) | **Complete** | Retain & extend in `PR-I3` | `normalizeEntityName()` + `validateCorpusSplits()` enforce cross-split entity isolation; `v3` tests verify zero overlap across `dev`, `held_out`, and `controls`. |
| **R4.1** | §4 Source metadata (`url`, `published_at`, `retrieved_at`, `available_at_cutoff`, `reveals_outcome`) & `assessment_cutoff` populated | `PR-C` (`#8`), `PR-F2` (`#9`) | **Partial** — schema complete, **`0/29` seed cases populated** | `PR-I1` (29 legacy), `PR-I2` (61 new core), `PR-I3` (20 controls) | `100%` of backtest-eligible `v3` cases populate `assessment_cutoff !== null`, `>= 1` source with `available_at_cutoff: true && reveals_outcome: false`, and non-empty `source_ids` on all high-confidence causes; all URLs audited in `eval/datasets/v3/SOURCES_AUDIT.md`. Verified by `validate.ts` + checker audit. |
| **R4.2** | §4 Temporal contamination & ground-truth isolation: strict `backtest` fail-closed isolation vs. separate `live-search` | `PR-F1` (`#10`), `PR-G` (`#15`) | **Partial** — unblinded `evalCase` in `live-search`, fail-open `searchResults` filter, `backtest` allowed on `null` cutoff, `citationValidity` checks full sources, unscrubbed/post-cutoff Loot Drop data injected | `PR-H1` | Universal blinding in both modes; reject `assessment_cutoff: null` in `backtest`; fail-closed `searchResults` filter; `citationValidity` strictly against `allowedSources` in `backtest`; **fail-closed Loot Drop cutoff exclusion** (exclude missing/invalid/post-cutoff `staticSnapshotDate` + live enrichments; never synthesise historical stats; increment `n_excluded`); mechanical `held_out` run guard. Verified by adversarial isolation tests in `tests/eval/runners.test.ts` & `scorers.test.ts`. |
| **R4.3** | §4 No hardcoded `expected_verdict` | `PR-C` (`#8`, `77fafde`) | **Complete** | Retain (`PR-H1` preserves) | Absent from `case.schema.json`; explicitly forbidden in `eval/rubrics/v2/grading.md`. |
| **R5.1** | §5 Comparable experiment matrix `E0`–`E4` on frozen corpus | `PR-G` (`#15`, `901481d`) | **Partial** — harness exists, `0` actual `E0`–`E4` runs committed, `E0` calls Falsify `plan()`, no prompt loader or CLI | `PR-H1` (`E0` independence + prompt loader), `PR-K1` (CLI + actual `E0`–`E4` runs) | `E0` makes `0` calls to `plan()` or `lootDropReader`; `eval/runners/prompts.ts` separates baseline vs. `prompt.md`; `eval/runners/cli.ts` executes reproducible `E0`–`E4` runs on frozen `eval/datasets/v3/` `dev` + isolated `controls` (`held_out` gated on owner sign-off). Verified by `tests/eval/runners.test.ts` & committed run artifacts. |
| **R5.2** | §5 Experiments `E5` (similarity ranking), `E6` (alt web search), `E7` (dev-only exploratory empirical weights) | Omitted from Phase 1 plan | **Deferred** | **Deferred (`PR-K2`)** — post-`E0`–`E4` review | Explicitly excluded from Phase 2 execution until `E0`–`E4` baseline results on `eval/datasets/v3/` are reviewed and approved by the project owner. |
| **R6.1** | §6 Run metadata & provenance (`model.release`, `prompt`/`scoring` SHA + changelog refs, `corpus_sha256`) | `PR-C` (`#8`), `PR-G` (`#15`) | **Partial** — `provenance.ts` validates pins/hashes, but existing comparison `metadata.json` is non-conforming and `changelog_ref` anchors are unchecked | `PR-H1` (changelog-anchor check), `PR-K1` (`RunMetadataSchema`-valid `E0`–`E4` runs) | `provenance.ts` verifies `changelog_ref` anchors when `repoRoot` is present; every new `eval/runs/*/metadata.json` passes `RunMetadataSchema.parse()` with exact pinned `model.release` and `v3` `corpus_sha256`. *(Keep `2027-01-01-baseline-v0.8-vs-hardened-v0.8/` immutable as historical artifact.)* |
| **R7.1** | §7 Storage, versioning & ownership (`tests/eval/` fast offline CI, `experiments/` & `v2` immutable, `eval/` layout, hard split) | `PR-0` (`#5`), `PR-C` (`#8`), `PR-F1` (`#10`), `PR-F2` (`#9`), `PR-G` (`#15`) | **Complete** | Retain (`v2` & `experiments/` immutable; add `v3/`) | `experiments/` and `eval/datasets/v2/` remain unmodified; `npm run test:eval` remains fast & 100% offline; append-only `writeRunDir` refuses overwrites (`PR-K1`). |
| **R8.1** | §8 Optional DeepEval TS Beta judge/tracing + 2-case spike | Explicitly deferred | **Deferred** | **Deferred** — requires dev-dependency & LLM-judge approval | Zero dependencies added; revisit only after deterministic `E0`–`E4` baselines on the 110-case `v3` corpus are reviewed. |
| **R9.1** | §9.2 Zero-dependency opt-in JSONL telemetry (`FALSIFY_TRACE_FILE`, 5 core spans, privacy allowlist) | `PR-D` (`#6`), `PR-E3` (`#14`) | **Partial** — 5 spans wired; minor delta: `softFailureCount`/`truncatedFieldCount` emitted instead of `softFailures[]`/`truncatedFields[]` arrays | **Deferred** — requires `src/` approval | No `src/` edits permitted in Phase 2. Log array-vs-count delta for a future backend PR if approved. |
| **R9.2** | §9.1/§9.3 Loot Drop client hardening (fallback isolation, dedup, bounded monotonic caches, `parseStats`/`htmlText`, caps, body cancel + fatal UTF-8) | `PR-A` (`#11`, `44e5aa5`) | **Complete** | Retain (no `src/` edits) | Verified in `src/loot-drop/site.ts`, `site-json.ts`, and unit tests. |
| **R9.3** | §9.1/§9.3 Eval v1 gate bugfixes (`evaluateRegression()` NaN/dup/slice/internal-null/pre-rounding/`statsUnavailableCount`) | `PR-B` (`#7`, `2ad9613`) | **Complete** | Retain | Verified in `tests/eval/eval-regression.ts` (20 unit tests passing). |
| **R9.4** | §9.1/§9.3 Domain, scoring & privacy fixes (`plan()`, `SMALL_SAMPLE_THRESHOLD`, `status`/trim, `assess()` `proposalName`, `sanitizeWarnings`, `coveragePercent`, `-0`) | `PR-E1` (`#12`, `99b031b`) | **Complete** | Retain (no `src/` edits) | Verified in `src/domain/*`, `src/rest/contract.ts`, and unit tests. |
| **R9.5** | §9.1/§9.3 Transport security & MCP/REST parity (`/mcp` guards/rate-limit/envelopes, Host/Origin, dedupe wiring, disconnect abort, warning parity, burst/concurrency limits) | `PR-E2` (`#13`, `26fe753`) | **Partial** — transport guards/dedupe/abort complete; MCP warning sanitization, fixed-window `2×` burst, non-monotonic clock clamp (`rate-limit.ts` protected by `AGENTS.md`), and distinct-category concurrency cap remain | **Deferred** — requires `src/` approval | No `src/` edits permitted in Phase 2. Tracked separately as backend hardening backlog. |
| **R9.6** | Plan §1 Baseline preservation & Original `v0.8` vs. Hardened `v0.8` comparison | `PR-0` (`#5`), `PR-G` (`#15`) | **Complete** | Retain (immutable artifact) | Tag `baseline-v0.8` (`0f128ff`) and `eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8/` (`10/10` probes improved, `0` regressions) remain untouched. |

---

## 7. Phase 2 Execution Plan (Waves 4–7 through `PR-K1`)

> **Guardrails:** Strictly inside `eval/`, `tests/eval/`, and `docs/`. Zero edits to `src/`, `prompt.md`, backend scoring/retrieval, `package.json`, `experiments/`, or `eval/datasets/v2/`. Zero LLM-as-a-judge / DeepEval. `npm test` stays 100% offline.

### Dependency Graph

```text
Wave 4 — Evaluation Isolation & Eval-Only Schema Extensions (blocks Waves 5–7)
  └─ PR-H1: Fail-Closed Isolation, Loot Drop Cutoff Exclusion, Entity-Leak,
            E0 Independence, held_out Guard & Eval-Only Schema Extensions

Wave 5 — 110-Case Evidence-Gated Corpus (eval/datasets/v3/; v2 stays immutable)
  ├─ PR-I1: Backfill & Reclassify 29 Legacy Seed Cases → eval/datasets/v3/
  ├─ PR-I2: Expand Core Dataset to 90 Source-Verified Cases (54 dev / 36 held_out)
  └─ PR-I3: Curate 20 Household-Name Controls (12 dev / 8 held_out) & Freeze v3 Manifest

Wave 6 — Benchmarks 3 & 4, Cross-Cutting Scorers & metrics.md v2 Compliance
  └─ PR-J1: Full Deterministic Scorers, Standardized Metric Envelopes & Control Isolation
            (stacked on PR-H1; can run in parallel with Wave 5)

Wave 7 — Executable E0–E4 Runner CLI & First Reproducible Baseline Runs
  └─ PR-K1: CLI, Adapters, Append-Only Run Writer & E0–E4 Runs on Frozen v3
            (dev + isolated controls; held_out gated on owner sign-off)

Deferred (NOT executed in Phase 2)
  ├─ PR-K2: E5 (similarity ranking), E6 (alt search), E7 (dev-only empirical weights)
  │         — deferred until E0–E4 baseline results are reviewed
  ├─ Minor src/ §9 residuals (MCP warning sanitization, telemetry arrays, rate-limit/concurrency)
  │         — deferred pending separate backend approval
  └─ DeepEval TypeScript Beta (§8)
            — deferred pending dev-dependency & LLM-judge approval
```

### Phase 2 PR Scope, Deliverables, Acceptance Criteria & Verification

#### `PR-H1` — Evaluation Isolation Hardening & Eval-Only Schema Extensions (Wave 4)
- **Branch:** `fix/eval-v2-isolation`
- **Base:** current `main` (post-`PR #15`)
- **Owned files:** `eval/schema/case.schema.json`, `eval/schema/validate.ts`, `eval/scorers/retrieval.ts`, `eval/scorers/temporal.ts`, `eval/runners/types.ts`, `eval/runners/provenance.ts`, `eval/runners/run-experiment.ts`, `eval/runners/prompts.ts` *(new)*, `tests/eval/schema.test.ts`, `tests/eval/scorers.test.ts`, `tests/eval/runners.test.ts`
- **Deliverables:**
  1. **Universal ground-truth blinding:** Replace `options.mode === 'backtest' ? createBlindedBacktestCase(...) : evalCase` with `createBlindedCase()` across **both** `backtest` and `live-search` modes so `company`, `outcome`, `causes`, `comparable_companies`, `changed_conditions`, `internal_only_signals`, and `notes` are never exposed to `hostProvider` or `searchProvider`.
  2. **Fail-closed `backtest` evidence filtering:**
     - Reject `mode: 'backtest'` when `evalCase.assessment_cutoff === null` unless an explicit non-promotable diagnostic option is passed (cases lacking a valid cutoff are excluded from valid scored counts and never counted as successes).
     - Filter `searchResults` fail-closed: drop any item missing explicit `available_at_cutoff === true`, missing explicit `reveals_outcome === false`, or lacking a valid calendar date `published_at <= evalCase.assessment_cutoff`.
  3. **Fail-closed Loot Drop cutoff isolation:**
     - In `mode: "backtest"`, inspect Loot Drop bundle/stats provenance. If `staticSnapshotDate` is missing, not a valid calendar date, or `> evalCase.assessment_cutoff`, **exclude** the Loot Drop data completely (`categoryData = null`, `statsSource = null`, record explicit `lootDropExcludedReason`, increment `n_excluded`, never count excluded observations as valid scored results).
     - Strip any post-cutoff live enrichments (`liveCount`, `freshnessGap`) from Loot Drop bundles in `backtest` mode unless verified as pre-cutoff.
     - **Never synthesise historical statistics from current data** and never rely on company-name scrubbing + warnings as a substitute for cutoff exclusion.
     - Current Loot Drop data is permitted in `mode: "live-search"` (with pinned `retrieved_at`) or in `backtest` strictly when a verified pre-cutoff archived snapshot exists.
  4. **Mode-aware `citationValidity()` + 5-way failure breakdown:** Validate citations strictly against `allowedSources` in `backtest` mode (enforcing `available_at_cutoff: true && reveals_outcome: false`) and return explicit counts for `broken_url`, `unmatched_source`, `temporal_leak`, `outcome_leak`, and `unsupported_claim`.
  5. **Self-match exclusion & entity-leak detection:** Exclude normalized matches to `evalCase.company` in `retrieval.ts` (`0` credit, never a hit) and track `selfMatchLeakCount` and `entityNameLeakCount` (scanning `queries`, `comparableCompanies`, and `rationale`).
  6. **Native baseline independence & prompt loader:** Ensure `E0` (`promptMode: 'baseline'`) makes `0` calls to Falsify `plan()` and `0` calls to `lootDropReader`. Load versioned baseline prompt template vs. `prompt.md` through `eval/runners/prompts.ts` (read-only on `prompt.md`).
  7. **Mechanical `held_out` guard & changelog-anchor check:** Require explicit `confirmHeldOutMilestone: true` to run `split: 'held_out'` in `runExperiment()`, and verify `changelog_ref` anchors in `provenance.ts` when `repoRoot` is present.
  8. **Eval-only schema extensions:** Add optional validated fields to `eval/schema/case.schema.json` and `eval/schema/validate.ts`: `primary_cohort` (enum of the 9 core cohorts + `memorisation_control`), `acquisition_outcome` (`successful` | `distressed` | `unknown`, valid only when `outcome === 'acquired'`), `control_split` (`dev` | `held_out`, valid only when `split === 'control'`), and `memorisation_markers` (`string[]`). Zero changes to `src/` schemas.
- **Acceptance criteria:**
  - `hostProvider` and `searchProvider` never receive ground-truth fields in either `backtest` or `live-search`.
  - `backtest` fails closed on `assessment_cutoff: null`, missing/invalid `searchResults` temporal metadata, and missing/invalid/post-cutoff Loot Drop `staticSnapshotDate` (with `categoryData === null`, `lootDropExcludedReason` populated, and excluded observations never counted as valid scored results).
  - Post-cutoff/outcome-revealing citations score `0` valid with exact 5-way breakdown counts.
  - Self-matches (including legal-suffix/diacritic variants of `evalCase.company`) score `0` retrieval credit and increment `selfMatchLeakCount`.
  - `E0` invokes neither `plan()` nor `lootDropReader`; `held_out` throws without `confirmHeldOutMilestone: true`.
  - Schema extensions validate strictly in `eval/schema/` with zero `src/` edits.
- **Verification method:** `npm run format:check && npm run lint && npm test` plus independent adversarial tests in `tests/eval/{schema,scorers,runners}.test.ts` targeting every fail-closed boundary.

#### `PR-I1` — Backfill & Reclassify 29 Legacy Seed Cases into `eval/datasets/v3/` (Wave 5.1)
- **Branch:** `data/eval-v3-legacy-backfill`
- **Base:** merged `PR-H1`
- **Owned files:** `eval/datasets/v3/dev.jsonl`, `eval/datasets/v3/held_out.jsonl`, `eval/datasets/v3/controls.jsonl`, `eval/datasets/v3/manifest.json`, `eval/datasets/v3/SOURCES_AUDIT.md`, `tests/eval/schema.test.ts`
- **Deliverables:**
  - Source-verify all 29 legacy cases from frozen `eval/datasets/v2/` into `eval/datasets/v3/` (leaving `v2/` completely untouched): populate `assessment_cutoff`, `supporting_sources` (`url`, `published_at`, `retrieved_at`, `available_at_cutoff`, `reveals_outcome`, including `>= 1` pre-cutoff non-outcome-revealing source per backtest-eligible case), `comparable_companies`, `externally_observable_signals`, `internal_only_signals`, `changed_conditions` (for failures), `primary_cohort`, and non-empty `source_ids` on every high-confidence cause.
  - Reclassify `F06` (Elucify) and `F14` (Fello) out of `F*` into `A*` (`primary_cohort: "acquired"`) with verified `acquisition_outcome` (`successful` | `distressed` | `unknown`).
  - Resolve `F24` (CrowdMed `disputed_outcome`) via primary documentation or quarantine/replace it cleanly out of `held_out` with documented rationale.
  - Classify `C01`–`C05` between `active_lesser_known` and `successful_lesser_known` using documented profitability/ARR traction sources.
  - Record every source URL, publication date, retrieval date, and cutoff decision in `eval/datasets/v3/SOURCES_AUDIT.md`.
- **Acceptance criteria:**
  - `node eval/schema/validate.ts eval/datasets/v3` exits `0` with zero cross-split entity overlap.
  - `100%` of retained backtest-eligible legacy cases have `assessment_cutoff !== null`, `>= 1` source with `available_at_cutoff: true && reveals_outcome: false`, and `0` high-confidence causes with empty `source_ids`.
  - Zero fabricated URLs, publication dates, cutoffs, or causes.
- **Verification method:** `node eval/schema/validate.ts eval/datasets/v3`, `npm test`, and independent adversarial audit of sampled/flagged URLs, temporal flags, and `eval/datasets/v2/` immutability.

#### `PR-I2` — Expand Core Dataset to 90 Source-Verified Cases (Wave 5.2)
- **Branch:** `data/eval-v3-core-90`
- **Base:** merged `PR-I1`
- **Owned files:** `eval/datasets/v3/dev.jsonl`, `eval/datasets/v3/held_out.jsonl`, `eval/datasets/v3/manifest.json`, `eval/datasets/v3/SOURCES_AUDIT.md`
- **Deliverables:**
  - Curate and source-verify 61 additional lesser-known companies (drawing from clean pools such as `experiments/data/yc_companies.json`, `ld_articles.json` `topFunded` leads like `Zhongke Chuangxin` and `TuSimple` for `founder_conflict`, and verifiable founder postmortems, established press, or court filings) to reach the Design §3 target table:
    - `competition` (10: 6 dev / 4 held-out)
    - `exhausted_runway` (10: 6 dev / 4 held-out)
    - `no_pmf` (10: 6 dev / 4 held-out)
    - `founder_conflict` (10: 6 dev / 4 held-out)
    - `failed_fundraising` (10: 6 dev / 4 held-out)
    - `premature_tech_or_adoption` (10: 6 dev / 4 held-out)
    - `acquired` mixed `successful` & `distressed` (10: 6 dev / 4 held-out)
    - `active_lesser_known` (10: 6 dev / 4 held-out)
    - `successful_lesser_known` (10: 6 dev / 4 held-out)
  - **Honest shortfall rule:** The 110-case dataset is a concrete deliverable, not a documentation target. If strict evidence requirements prevent any cohort from reaching 10 verifiable cases, preserve the evidence gate, record the exact shortfall, candidate rejection log, and cohort counts in `eval/datasets/v3/SOURCES_AUDIT.md`, and classify `R3.1` as **`partial`** rather than relaxing standards or declaring completion.
- **Acceptance criteria:**
  - Target `54` dev + `36` held-out = `90` core cases (or documented evidence-gated count preserving the `60/40` split per cohort).
  - `0` household-name companies in `dev.jsonl` or `held_out.jsonl` (verified against the household-name blocklist).
  - `100%` of cases pass `EvalCaseSchema` and `validateCorpusSplits` with `assessment_cutoff !== null`, `>= 1` pre-cutoff non-outcome source, and `0` contradictory temporal metadata.
  - `acquired` cohort explicitly labels both `successful` and `distressed` outcomes.
- **Verification method:** `node eval/schema/validate.ts eval/datasets/v3`, automated cohort/blocklist/temporal audit script checks, and independent adversarial verification of evidence quality and benchmark eligibility.

#### `PR-I3` — Curate 20 Household-Name Controls & Freeze `v3` Manifest (Wave 5.3)
- **Branch:** `data/eval-v3-controls-freeze`
- **Base:** merged `PR-I2`
- **Owned files:** `eval/datasets/v3/controls.jsonl`, `eval/datasets/v3/manifest.json`, `eval/datasets/v3/SOURCES_AUDIT.md`, `tests/eval/schema.test.ts`
- **Deliverables:**
  - Populate `eval/datasets/v3/controls.jsonl` with 20 balanced source-verified household-name memorisation controls: 10 iconic winners/IPOs (e.g., `Airbnb`, `Coinbase`, `Uber`, etc.) and 10 infamous failures (e.g., `WeWork`, `FTX`, `Theranos`, `Quibi`, `Stadia`, `Byju's`, etc.), split `12` `control_split: "dev"` and `8` `control_split: "held_out"`, each with blinded `idea_blinded`, pre-cutoff sources, outcome sources, and `memorisation_markers`.
  - Freeze `eval/datasets/v3/manifest.json` (SHA-256 + exact counts for all 3 split files) and document final corpus totals (and any cohort shortfall) in `SOURCES_AUDIT.md`.
  - Add offline corpus-completeness, manifest-hash, cohort-coverage, blocklist, and cross-split entity-isolation tests to `tests/eval/schema.test.ts` (keeping `eval/datasets/v2/` untouched).
- **Acceptance criteria:**
  - `node eval/schema/validate.ts eval/datasets/v3` reports `dev=54, held_out=36, controls=20 (manifest verified)` (or explicitly recorded evidence-gated core shortfall).
  - Zero entity overlap between `controls.jsonl` and core splits (`dev.jsonl` / `held_out.jsonl`).
  - `eval/datasets/v3/` frozen before any Wave 7 experiments execute.
- **Verification method:** `node eval/schema/validate.ts eval/datasets/v3`, `npm run format:check && npm run lint && npm test`, and independent adversarial check of manifest immutability, control balance, and split isolation.

#### `PR-J1` — Benchmarks 3 & 4, Cross-Cutting Scorers & `metrics.md` v2 Compliance (Wave 6)
- **Branch:** `feat/eval-v2-full-scorers`
- **Base:** merged `PR-H1` (can execute in parallel with Wave 5)
- **Owned files:** `eval/scorers/prebuild.ts` *(new)*, `eval/scorers/rebuild.ts` *(new)*, `eval/scorers/operational.ts` *(new)*, `eval/scorers/attribution.ts`, `eval/scorers/retrieval.ts`, `eval/scorers/index.ts`, `eval/runners/types.ts`, `eval/runners/run-experiment.ts`, `tests/eval/scorers.test.ts`, `tests/eval/runners.test.ts`
- **Deliverables:**
  1. **Standardized metric envelope & unrounded gating:** Represent every aggregate metric as `{ value, numerator, denominator, n_eligible, n_excluded }` with `null` on zero denominator (never counting missing or ineligible observations as successes), non-finite rejection, and pre-rounding threshold comparisons per [eval/rubrics/v2/metrics.md](../eval/rubrics/v2/metrics.md).
  2. **Benchmark 1 & 2 upgrades:** Optional external `0`–`3` graded relevance sheet ingestion for Benchmark 1; restrict Benchmark 2 `Macro F1` strictly to `dissolved`/`shutdown` cases with `all`, `high_confidence`, and `primary_only` stratifications and claim-level support verification.
  3. **Benchmark 3 scorer (`eval/scorers/prebuild.ts`):** `evidence accuracy`, `risk identification recall` (denominator strictly `externally_observable_signals` in `backtest`), healthy-cohort `false-positive rate` (scoped strictly to `successful_lesser_known` / healthy `active`, never `controls.jsonl`), claim-level unsupported risk-flag diagnostic, and `internalNullRate`.
  4. **Benchmark 4 scorer (`eval/scorers/rebuild.ts`):** `changed-condition identification` (recall/precision/F1), empty-gold false-change restraint (`|gold| === 0`), `evidence accuracy`, normalized `structural relevance` (`mean(s_j / 2)`), and binary linked rate (`s_j === 2`).
  5. **Cross-cutting operational scorer (`eval/scorers/operational.ts`):** `abstention accuracy` (+ precision/recall & `internalNullRate`), `latency` (`p50`/`p95`/`p99` wall-clock + optional telemetry net latency), `cost` (token counts + pinned pricing table), `reproducibility` (`k >= 3` `agreement_rate` & `score_stddev`, returning `null` when `k < 2`), and `memorisation_signal` detection / isolated `controls` reporting in `metrics.json` and `summary.md`.
- **Acceptance criteria:**
  - Every metric formula and edge case in `eval/rubrics/v2/metrics.md` §§1–7 passes deterministic offline unit + adversarial tests (`0`-denominator → `null`, `NaN`/`Infinity` rejection, pre-rounding gate boundary, missing/excluded observations never counted as successes, control isolation).
  - `runExperiment()` captures wall-clock per-case latency and optional token/cost metadata and outputs `metrics.md`-compliant `metrics.json` and `summary.md`.
- **Verification method:** `npm run format:check && npm run lint && npm test` plus independent adversarial formula/edge-case verification against `eval/rubrics/v2/metrics.md`.

#### `PR-K1` — Executable `E0`–`E4` Runner CLI & First Reproducible Baseline Runs (Wave 7)
- **Branch:** `feat/eval-v2-baseline-runs`
- **Base:** merged `PR-I3` and `PR-J1`
- **Owned files:** `eval/runners/cli.ts` *(new)*, `eval/runners/adapters.ts` *(new)*, `eval/runs/YYYY-MM-DD-e*-dev/*` *(new)*, `eval/runs/YYYY-MM-DD-e*-control/*` *(new)*, `eval/runs/README.md`, `tests/eval/runners.test.ts`
- **Deliverables:**
  1. Executable CLI entrypoint (`node eval/runners/cli.ts --experiment E0..E4 --mode backtest|live-search --split dev|control|held_out ...`) with pluggable offline replay and live host/search adapters (zero new dependencies), strict `RunMetadataSchema` validation, and immutable append-only `writeRunDir` (refusing to overwrite existing run directories).
  2. Execute and commit the first reproducible **`E0`–`E4` `backtest` baseline runs** on frozen `eval/datasets/v3/dev.jsonl` and isolated `eval/datasets/v3/controls.jsonl` (`control_split: "dev"`), plus `summary.md` comparing `E1`–`E4` against the independent `E0` baseline. In `backtest`, Loot Drop data lacking verified pre-cutoff provenance is excluded fail-closed (reported explicitly in `n_excluded` and `lootDropExcludedReason` — never synthesised).
  3. Keep `eval/datasets/v3/held_out.jsonl` untouched until the owner explicitly approves a milestone held-out run.
- **Acceptance criteria:**
  - Every committed `eval/runs/*/metadata.json` passes `RunMetadataSchema.parse()` with exact pinned `model.release`, `corpus_sha256` matching `eval/datasets/v3/manifest.json`, and valid `PROMPT_CHANGELOG.md`/`CHANGELOG.md` commit refs.
  - `0` temporal leaks, `0` outcome leaks, `0` self-match leaks, `0` ground-truth leaks into provider inputs, and `internalNullRate === 1.0` across all `backtest` runs.
  - `controls` metrics reported in a dedicated isolated section and never merged into core scores.
  - Existing `eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8/` remains untouched.
- **Verification method:** `npm run format:check && npm run lint && npm test`, `RunMetadataSchema` verification on every committed run directory, and independent adversarial `DESIGN_TRACEABILITY` audit across all requirements `R1.1`–`R9.6`.
