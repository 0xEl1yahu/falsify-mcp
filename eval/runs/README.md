# Eval v2 Runs

Append-only archive of reproducible evaluation runs produced by [`eval/runners/`](../runners/).

## Governance Rules

- **Append-only:** never overwrite or delete past run directories (preserve failed runs too).
- **Split isolation:** `dev.jsonl` (17 cases) and `held_out.jsonl` (12 cases) are always evaluated and reported separately. Never tune prompts, scoring weights, or heuristics against `held_out.jsonl`.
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

### Side-by-Side Comparison (`baseline-v0.8` vs. Current `HEAD`)

Runs 100% offline using frozen fixtures from `experiments/data/` against a temporary detached `git worktree` checked out at immutable tag `baseline-v0.8` (`0f128ff3f58c6b1c43480d97b0ee42f7481b2c71`) and current `HEAD`:

```bash
node eval/runners/compare-baseline.ts
```

Output is written to `eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8/`. The temporary worktree is always removed in `finally`.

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
