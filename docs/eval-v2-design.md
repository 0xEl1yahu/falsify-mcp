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
