# Falsify Experiment Harness

Everything for the locked full Stage 1–2 experiment on branch `experiment/loot-drop-eval` lives under `experiments/` (zero changes to `src/`).

## Layout
- `data/` — frozen inputs & generated fixtures (`yc_companies.json`, `ld_database_stats.json`, `ld_articles.json`, `ld_explore_counts.json`, `candidates.json`, `fixtures.json`, `manifest.json`).
- `scripts/`
  - `build-corpus.mjs` — seeded stratified YC sampler (`--sample`) & anti-leakage validator (`--validate`).
  - `build-fixtures.mjs` — dirty-data-filtered Loot Drop fixture builder, SHA-256 manifest, interleaved worker queue (`--queue`), and blind judge packets (`--judge-packets`).
  - `score-and-diff.mjs` — exact `riskIndex()` scorer (imports `../../src/scoring.ts` read-only), paired arm diffs, optional semantic judge merge, emits `.metrics.json` + `.summary.md`.
  - `run-codex-slice.mjs` — optional Codex CLI cross-harness slice (`--dry-run` safe, uses isolated temp `CODEX_HOME`).
- `runs/` — generated `queue.json`, `judge_packets.json`, and `judge_key.json`.
- `results/` — raw evaluation outputs, blind judge scores, metrics JSON, and markdown summaries.

## Workflow Commands

### 1. Sample 24 YC candidates (8 categories × 3)
```sh
node experiments/scripts/build-corpus.mjs --sample --seed 2026 --per-category 3 --exclude-pilot
```

### 2. Author `data/prompts.json` + `data/ground_truth.json` (24 failures + 4–5 active controls), then validate zero leakage
```sh
node experiments/scripts/build-corpus.mjs --validate
```

### 3. Build frozen Loot Drop fixtures (Arm A, B, B0, C) & interleaved worker queue (`112–116` jobs)
```sh
node experiments/scripts/build-fixtures.mjs
node experiments/scripts/build-fixtures.mjs --queue --arms A,B,B0,C
```

### 4. Execute blinded evaluations → save `results/antigravity.json`, then score + build blind judge packets
```sh
node experiments/scripts/score-and-diff.mjs --results experiments/results/antigravity.json
node experiments/scripts/build-fixtures.mjs --judge-packets --results experiments/results/antigravity.json
```
After the blind judge writes `results/judge_scores.json`, re-run with `--judge`:
```sh
node experiments/scripts/score-and-diff.mjs --results experiments/results/antigravity.json --judge experiments/results/judge_scores.json
```

### 5. Codex CLI cross-harness slice in a `tmux` window (6 prompts × `A,B,C` = 18 runs)
```sh
tmux new-window -n codex-eval "node experiments/scripts/run-codex-slice.mjs --prompts F03,F08,F12,F15,F18,C03 --arms A,B,C --concurrency 3; exec zsh"
```
*(Add `--dry-run` to preview selected jobs, or pass `--codex-bin /path/to/codex` if `codex` is not on the default shell `PATH`. Keeping it in a `tmux` window lets you observe progress live while `CODEX_HOME` stays isolated in a temp directory.)*
