# Eval v2 Runs

Append-only archive of reproducible evaluation runs produced by [`eval/runners/`](../runners/).

## Governance Rules

- **Append-only:** never overwrite or delete past run directories (preserve failed runs too).
- **Split isolation:** `dev.jsonl` and `held_out.jsonl` are always evaluated and reported separately (`v2`: `17` dev / `12` held-out; `v3-baseline`: `6` dev / `4` held-out / `2` isolated controls). Never tune prompts, scoring weights, or heuristics against `held_out.jsonl`.
- **Corpus integrity:** every run verifies `eval/datasets/v2/manifest.json` via `verifyManifest()` before executing and records the exact `corpus_sha256` in `metadata.json`.
- **Pinned provenance:** `E0`–`E4` runs require an exact `model.release` version or snapshot date (floating aliases like `latest` are rejected) plus prompt and scoring git commit SHAs.

## Run Directory Layout

```text
eval/runs/
  YYYY-MM-DD-<exp>-<split>/
    metadata.json    # Provenance, git SHAs, pinned model, corpus_sha256, ran_at
    metrics.json     # Deterministic summary metrics (per split when comparing)
    results.json     # Per-case outputs and probe details
    summary.md       # Human-readable report
```

## Reproduction Commands

### Verify Frozen Corpus Integrity

```bash
node eval/schema/validate.ts eval/datasets/v2
```

### Side-by-Side Comparison (`baseline-v0.8` vs. Current `HEAD` — Synthetic Offline Engine Diff)

Runs 100% offline using frozen fixtures from `experiments/data/` against a temporary detached `git worktree` checked out at immutable tag `baseline-v0.8` (`0f128ff3f58c6b1c43480d97b0ee42f7481b2c71`) and current `HEAD`:

```bash
node eval/runners/compare-baseline.ts
```

Output is written to `eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8/` (**synthetic deterministic engine diff, NOT a genuine model-based benchmark**). The temporary worktree is always removed in `finally`.

### Genuine Baseline Run (`E0` vs. Real Falsify MCP `E3` on `eval/datasets/v3-baseline/`)

First genuine model-based evaluation (`session-2027-01-02`, opaque `case_ref` blinding, max 4 `search_web` calls/case in `live-search`, 0 searches in `backtest`, real `node server.mjs` stdio MCP workflow for `E3`, `held_out.jsonl` untouched):

- **Summary & manual claim-level review:** [`2027-01-02-baseline-summary/summary.md`](2027-01-02-baseline-summary/summary.md) · [`review.md`](2027-01-02-baseline-summary/review.md)
- **Live-search (`dev`, `n=6`):** `2027-01-02-baseline-E0-live-search-dev/` · `2027-01-02-baseline-E3-live-search-dev/`
- **Live-search (`controls`, `n=2`, isolated):** `2027-01-02-baseline-E0-live-search-control/` · `2027-01-02-baseline-E3-live-search-control/`
- **Backtest (`dev` & `controls`):** `2027-01-02-baseline-E0-backtest-dev/` · `2027-01-02-baseline-E0-backtest-control/` *(incomplete alone without historical Loot Drop snapshots)*
- **Ineligible `E3` `backtest` records:** `2027-01-02-baseline-E3-backtest-dev/` (`n_excluded=6`) · `2027-01-02-baseline-E3-backtest-control/` (`n_excluded=2`) — live Loot Drop `staticSnapshotDate` (`2026-02-12`) post-dates all cutoffs (`2011–2023`).

Re-verify cohort integrity before reproducing:

```bash
node eval/schema/validate.ts eval/datasets/v3-baseline
```

### Controlled Experiment Matrix (`E0`–`E4`)

Import `runExperiment` and `writeRunDir` from `eval/runners/index.ts` with injected offline `hostProvider`, optional `searchProvider`, and (for `E2`–`E4`) `lootDropReader`:

| Experiment | Prompt | Web search | Loot Drop | Scoring |
| --- | --- | --- | --- | --- |
| `E0` | `baseline` | Yes | No | `none` |
| `E1` | `structured` | Yes | No | `none` |
| `E2` | `structured` | Yes | Yes | `none` |
| `E3` | `structured` | Yes | Yes | `historical` (`prebuildRiskIndex`) |
| `E4` | `structured` | Yes | Yes | `equal` (mean of 5 external dims) |

In `mode: 'backtest'`, runners pass strictly `filterBacktestSources(evalCase.supporting_sources)` and flag any leaked post-cutoff, outcome-revealing, or unknown citation via `checkTemporalLeakage()`.
