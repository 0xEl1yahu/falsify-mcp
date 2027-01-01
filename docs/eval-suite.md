# Evaluation Suite (`tests/eval/`)

> **Status:** Reference documentation of the current `v0.8` offline regression-gate suite.

The eval suite lives in `tests/eval/` and runs as part of `npm test` (or standalone via `npm run test:eval`). It consists of two files:

- **[eval-regression.ts](../tests/eval/eval-regression.ts)** — the regression-gate evaluator function (`evaluateRegression`) and thresholds.
- **[eval-regression.test.ts](../tests/eval/eval-regression.test.ts)** — 11 offline unit tests that feed synthetic cohorts into `evaluateRegression`.

> **Important distinction:** `npm run test:eval` does **not** run a live LLM or web searches. It verifies the **gatekeeper math** that scores completed model runs against `v0.8` quality thresholds. Scripts that generate corpus/judge runs live separately under `experiments/scripts/`.

---

## 1. Cohort & Thresholds (`REGRESSION_SLICE` & `V08_THRESHOLDS`)

`REGRESSION_SLICE` contains **8 cases**:
- **5 historical failures:** `F03`, `F08`, `F12`, `F15`, `F18`
- **3 active controls:** `C03`, `C01`, `C02`

`evaluateRegression(runs, truthById, statsByCategory)` computes 5 gates and fails if **any** threshold is missed:

| Gate | Threshold | What it prevents |
| --- | --- | --- |
| **Average prebuild coverage** | `>= 80%` | Incomplete answers leaving too much category weight uncovered (uses `run.coveragePercent`, falls back to `prebuildRiskIndex(...)`, or `0` if stats are missing) |
| **Internal null discipline** | `=== 1.0` (100%) | Any model run fabricating a level for `Ran Out of Cash` or `Team/Founder Conflict` (both `internalReadiness` entries must be `status: 'unassessed_internal'` with `level: null`, and legacy levels must be `null` or absent) |
| **Verified shutdown stops** | `>= 2` | Failing to call `stop` on verified historical shutdowns with direct precedents |
| **Active control false stops** | `<= 0` | Calling `stop` on a healthy, active control product |
| **Active control judge alignment** | `>= 1.5` | Weak alignment between the verdict and the judge rubric on active controls (fails if missing/`null` or below `1.5`) |

---

## 2. What the 11 Tests Verify

1. `REGRESSION_SLICE` and `V08_THRESHOLDS` match the expected `v0.8` contract.
2. Empty `runs` fails cleanly with `'No regression runs supplied.'`.
3. A passing synthetic `v0.8` cohort passes all 5 gates with `0` failures.
4. Coverage below `80%` fails.
5. Missing `coveragePercent` + `null` category stats falls back to `0%` and fails.
6. A non-null `legacyInternalLevels` entry drops `internalNullRate` below `1.0` and fails.
7. A missing or non-null `internalReadiness` entry fails.
8. Fewer than `2` `stop` verdicts on verified shutdowns fails.
9. Even `1` `stop` verdict on an active control fails.
10. Active control `judgeAlignment` below `1.5` or `null` fails.
11. A synthetic **`v0.7` baseline** cohort fails with all 4 expected failure messages (coverage `10%`, internal null rate `0`, verified shutdown stops `0/4`, judge alignment `1.4`).
