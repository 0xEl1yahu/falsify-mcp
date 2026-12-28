# Falsify Experiment Plan — Branch `experiment/loot-drop-eval`

> **Branch:** `experiment/loot-drop-eval` (branched off `main` at `f8ccb27`).  
> **Scope status:** **Complete** (2026-12-28). Stage 0, the 6-prompt × 5-arm **pilot**, full **Stages 1–2** (`29` prompts × `A, B, B0, C` = `116/116` runs + `116/116` blind judge scores), and the **`6`-prompt Codex CLI cross-harness slice** (`18/18` runs in `tmux`) are all complete. Results: [antigravity.summary.md](./results/antigravity.summary.md) and [codex.summary.md](./results/codex.summary.md). All work stays strictly inside `experiments/`; pre-existing uncommitted files and `src/` remain untouched.

---

## 1. Status: Done vs. Not Done

| Component | Status | Notes |
| :--- | :--- | :--- |
| **Stage 0: Retrieval Gate** | **Done** | Tested Antigravity native `search_web` against all 4 Loot Drop JSON endpoints (`0/4` retrievable) and 2 HTML pages (`/deep-dive/developer-tools`, `/why-they-fail` — partial/contaminated). Direct server-side HTTP or pre-fetched snapshots are required for any Loot Drop stats. |
| **Stage 1 (Pilot): Blind YC Corpus** | **Done (pilot `n=6`)** | Downloaded `ycgraveyard/companies.json` (`1,073` startups), seeded sample (`seed=42`) of 6 stratified failures (`Invaria`, `Spoken`, `EnvKey`, `Queenly`, `Paperplane`, `AvairSense`), built blind `prompts.json` + verified `ground_truth.json` (`2` verified founder shutdowns, `4` status-only). |
| **Stage 2 (Pilot): 5-Arm Evaluation** | **Done (`30/30` runs)** | Ran 6 prompts × 5 arms (`A–E`) in isolated subagents (3 `search_web` calls each), scored deterministically via `src/scoring.ts`'s `riskIndex()`. Key finding: **Arm C** caught `2/2` verified shutdowns (`stop`) and `Spoken`'s modest revenue ceiling; **Arm E** added outlier noise and dropped `Ran Out of Cash` `null` discipline to `0/6`. |
| **Stage 1 (Full): `n=24` Failures + Controls** | **Done (`29` prompts)** | Built `24` YC failures across `8` categories (`6` verified founder-stated/post-mortem, `18` status-only incl. `2` acquisitions flagged) + `5` active controls (`Plausible`, `Tally`, `Stillwhite`, `Buttondown`, `Polar`). Passed `build-corpus.mjs --validate` with `0` leaks. |
| **Stage 2 (Full): Paired Matrix + Blind Judge** | **Done (`116/116` + `116/116`)** | Ran `29` prompts × `4` arms (`A, B, B0, C`) in isolated Antigravity workflows (`0` schema errors) + `116/116` anonymized semantic judge scores. See [results/antigravity.summary.md](./results/antigravity.summary.md). |
| **Cross-Harness Codex CLI Slice** | **Done (`18/18` runs)** | Ran `6` prompts (`F03, F08, F12, F15, F18, C03`) × `3` arms (`A, B, C`) via `codex-cli 0.180.0` in `tmux` session `codex-eval` (`0` errors, `0` schema errors). See [results/codex.summary.md](./results/codex.summary.md). |
| **Deterministic Experiment Scripts** | **Done** | Implemented `build-corpus.mjs`, `build-fixtures.mjs`, `score-and-diff.mjs`, `run-codex-slice.mjs`, `run_stage2_workflow.py`, and `run_judge_workflow.py` under `experiments/scripts/`. |

*(Pilot raw files currently live outside the repo in `<appDataDir>/brain/a9ef17bf-9508-4e93-9500-4bfd1ffec523/scratch/exp-loot-drop/`.)*

---

## 2. Full Scope for Stages 1–2

### Stage 1: Full Blind Corpus (`28–29` Prompts)
- **Failures (`n = 24` from `ycgraveyard/companies.json`):**
  - Stratified across **8 Loot Drop categories** (`3` per category) covering large samples, small/volatile samples, regulated sectors, and hardware:
    - `Developer Tools`, `SaaS (B2B)`, `Marketplace`, `AI`, `Financial & Fintech`, `Hardware`, `CleanTech`, `Medical` *(or `EdTech` / `Consumer Electronics` depending on pool depth)*.
  - Keep the 6 pilot IDs **tagged** (either excluded as a held-in dev set or clearly marked so metrics can be reported both with and without pilot prompts).
  - **Two-tier ground truth in `ground_truth.json`:**
    - `founder_postmortem` / `founder_stated` *(primary accuracy tier — aim for ≥ 8–10 startups with documented shutdown reasons, not just YC Inactive labels)*
    - `status_only` *(secondary tier — track detection & risk framing without asserting unverified causes)*
- **Active / Viable Controls (`n = 4–5`):**
  - Rewritten, blinded descriptions of currently active, growing/profitable startups across matching categories (e.g., B2B SaaS, DevTools, Marketplace, AI/Fintech).
  - Purpose: measure **discrimination** (true `stop`/`narrow` on failures vs. false `stop` on viable ideas) — prevents rewarding arms that simply scream `stop` at everything.
- **Anti-leakage rules:** Strip company name, founder names, exact dates, YC batch, website domain, and distinctive funding numbers. Run an automated leakage check before Stage 2 starts.

### Stage 2: Locked Arm Matrix (`A, B, B0, C`)
Informed directly by the pilot results:

| Arm | Definition | Why Included |
| :--- | :--- | :--- |
| **Arm A (`main`)** | Current 4-field static `/deep-dive/<slug>` stats + 7 questions + `score_assessment` | Baseline of what `falsify-mcp` ships today. |
| **Arm B (tightened)** | `main` + live `n` / freshness gap + canonical 7-cause global baseline + `redFlags`/`metricsToWatch`/`relatedTypes` **+ 2 prompt guardrails** (mandatory incumbent *shutdown/inactive* search; strict `null` rule for internal `Ran Out of Cash`) | Candidate upgrade for `falsify-mcp`. |
| **Arm B0 (ablation)** | Tightened Arm B **without** the 2 new prompt guardrails | Separates **Loot Drop data gain** from **prompt-guardrail gain**. |
| **Arm C (Bare Host)** | No MCP, no Loot Drop, no 7-question schema — pure native web search | Strongest pilot baseline (`2/2` shutdowns, highest citation count). |
| **Arm E *(retired)*** | Bulk `rebuilds-list` + `topFundedComps` | **Dropped:** pilot showed outlier noise (`Argo AI`, `WeWork`, `SVB`, `Northvolt`) and `0/6` `Ran Out of Cash` `null` discipline. |

- **Locked run counts:**
  - Full Antigravity matrix: `28–29` prompts × `4` arms (`A, B, B0, C`) = **`112–116` runs**
  - Codex CLI cross-harness slice: `6` prompts × `3` arms (`A, B, C`) = **`18` runs**
- **Execution hygiene:** Interleave arms per prompt, pin identical model/search cap (`3–4` searches/run) across all arms, isolate every run in a fresh context with **no** access to `ground_truth.json` or sibling outputs.

### Upgraded Grading Rubric
Fixes the pilot's automated substring quirk against Arm C:
1. **Verdict discrimination:** `stop` / `narrow` / `test` / `build` split separately for `founder_postmortem` failures, `status_only` failures, and `active_controls`.
2. **Dead-startup recall vs. stale-listicle rate:** exact count of verified failures caught as `FAIL` vs. misclassified as active `COMP(stale)`.
3. **Blind semantic risk scoring:** anonymized LLM-judge scores alignment between each run's top risks and `ground_truth.json` *without* seeing arm labels or requiring exact Loot Drop wording.
4. **Epistemic discipline:** `null` rate on `Team/Founder Conflict`, `Ran Out of Cash`, and any other unobservable internal dimension.
5. **Weighted diagnostic integrity:** exact `answeredDimensions`, `coveragePercent`, `possibleRange` width (computed via `src/scoring.ts`).
6. **Evidence & actionability:** unique non-Loot-Drop citations, distinct competitors, concrete failures, presence of `baseline` + numeric `threshold`.
7. **Cost & latency:** search call count, wall-clock time per run, JSON validity rate.

---

## 3. Build vs. Use Agents

### Build (small, deterministic Node scripts — keep in `experiments/scripts/`, zero `src/` edits)

| Script | Responsibility | Why Scripted (Not Agent) |
| :--- | :--- | :--- |
| `experiments/scripts/build-corpus.mjs` | Seeded stratified sampler from `yc_companies.json` (dedupes pilot IDs, writes candidate JSON) + **anti-leakage validator** (fails if `prompts.json` contains company name, founder surname, domain, batch, or exact funding string). | Reproducibility, zero accidental leakage. |
| `experiments/scripts/build-fixtures.mjs` | Snapshots Loot Drop endpoints (`database-stats`, `product-type-articles.json`, `database-explore` counts), filters `topCauses` strictly to 7 canonical causes (drops dirty Ahalife row), ignores broken `marketDistribution`, computes static-vs-live `freshnessGap`, writes frozen `fixtures.json` with SHA-256 + timestamp. | Eliminates live drift mid-experiment and enforces dirty-data guardrails identically across runs. |
| `experiments/scripts/score-and-diff.mjs` | Reads raw run JSONs, calls `riskIndex()` from `../../src/scoring.ts` (read-only), validates schema, computes `null` rates, `possibleRange`, unique URL counts, `FAIL` vs. `COMP(stale)` flags, paired per-prompt arm deltas, and outputs markdown summary tables. | Exact math, zero transcription errors, repeatable across Antigravity & Codex outputs. |
| `experiments/scripts/run-codex-slice.mjs` | Runs the `6`-prompt Codex CLI slice (`A, B, C` = `18` runs) inside a dedicated **`tmux` window** using an isolated temp `CODEX_HOME`, writing identical raw JSON records for `score-and-diff.mjs` while letting you observe execution live. | Ensures Codex CLI parity and live observability without touching global `~/.codex/config.toml`. |

### Use Agents For (zero code needed)

| Task | How to Run | Notes |
| :--- | :--- | :--- |
| **Rewrite pitches + propose active controls** | 1 batch agent pass over sampled YC candidates → **quick human spot-check** before freezing `prompts.json`. | Agents rewrite naturally into modern blind pitches; `build-corpus.mjs` leakage check catches slips. |
| **Verify ground-truth shutdown causes** | Parallel web-search agents tagging each startup `founder_postmortem` / `founder_stated` / `status_only` with source URLs. | Never infer failure reasons for `status_only` startups. |
| **Execute blinded `(prompt, arm)` evaluations** | Dynamic `run_workflow` / batched `invoke_subagent` (`self`, capped `search_web` calls, strict JSON output, zero local file reads). | Gives true context isolation across all `84–112` runs and parallelizes cleanly. |
| **Blind semantic grading (Arm C fairness)** | Separate judge agent receives anonymized outputs (arm labels stripped) + `ground_truth.json` and emits rubric scores JSON. | Fixes the pilot's canonical-string matching bias against Arm C. |
| **Qualitative diff synthesis** | 1 coordinator pass inspecting `score-and-diff.mjs` output + judge JSON + `anchoring_notes`. | Turns numbers into concrete PR decisions for `prompt.md` / `src/site.ts`. |

---

## 4. Recommended Execution Order & Checkpoints
1. **Checkpoint 1 — Build scripts & freeze snapshots:** Implement `build-corpus.mjs`, `build-fixtures.mjs`, and `score-and-diff.mjs`; freeze `ld_*.json` and `fixtures.json`.
2. **Checkpoint 2 — Freeze Stage 1 corpus (`28–29` prompts):** Agent-draft blind pitches + active controls, run web ground-truth tagging, run leakage validator, human spot-check.
3. **Checkpoint 3 — Run Stage 2 (`84` core or `112` w/ ablation):** Batched blinded `run_workflow` / subagent waves → run `score-and-diff.mjs` → run blind semantic judge → produce final report.
4. **Checkpoint 4 — Codex CLI cross-harness slice (in `tmux`):** Launch `run-codex-slice.mjs` inside a dedicated `tmux` window (e.g., `tmux new-window -n codex-eval ...`) on `6` prompts across `A`, `B`, `C` (`18` runs) so execution can be observed live, then diff against Antigravity results via `score-and-diff.mjs`.
5. **Decision gate:** Only promote **Arm B** / prompt guardrails to `main` if Arm B matches or beats **Arm C** on verified shutdown recall & control discrimination *without* degrading `Ran Out of Cash` `null` discipline.
