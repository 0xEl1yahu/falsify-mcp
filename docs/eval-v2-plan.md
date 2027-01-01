# Falsify Evaluation Suite v2 & Hardening • Multi-PR Plan

> **Status:** Approved — Executing end-to-end.

**Design spec:** [eval-v2-design.md](eval-v2-design.md)

No new dependencies, no DeepEval / LLM-as-a-judge, and every PR keeps `npm test` 100% offline. PRs are stacked via GitHub base branches and merged automatically only after independent adversarial verification + CI pass.

---

## 1. Baseline Preservation (Before Any Hardening)

`PR-A`, `PR-E1`, and `PR-E2` change observable system behavior. Two versions must remain runnable and comparable in evaluation:

| Version | Git Reference | Purpose |
| --- | --- | --- |
| **Original `v0.8`** | Tag `baseline-v0.8` (cut from `main` immediately after Wave 0 docs merge, *before* `PR-A`) | Unmodified baseline before hardening |
| **Hardened `v0.8`** | Commit after `PR-A` + `PR-E1` + `PR-E2` | Measures whether correctness & reliability fixes improved or degraded assessment quality |

Never move or delete `baseline-v0.8`. `PR-G` must include an explicit comparison run of **Original `v0.8`** vs. **Hardened `v0.8`** against the same frozen corpus SHA-256.

---

## 2. Dependency Waves

```text
Wave 0 (prerequisite — must merge to main first!)
  └─ PR-0: Merge feature/ai-design docs & AGENTS.md → main
           Cut immutable tag `baseline-v0.8` from resulting main

Wave 1 (base: main — 4 independent PRs, zero file overlap)
  ├─ PR-A: Loot Drop Client Hardening             [required for frozen-evidence tests]
  ├─ PR-B: Eval v1 Gate Bugfixes                  [essential — fixes false passes]
  ├─ PR-C: Eval v2 Rubrics, Schema & Zod Validator
  └─ PR-D: Opt-In JSONL Telemetry Emitter         [optional for first baseline]

Wave 2 (stacked on Wave 1)
  ├─ PR-E1: Domain, Scoring & Privacy Fixes       ← depends on PR-A
  ├─ PR-E2: Transport Security & MCP/REST Parity  ← depends on PR-E1
  ├─ PR-E3: Wire 5 Telemetry Spans (owns Loot Drop + domain + transport)
  │                                               ← depends on PR-A, PR-D, PR-E1, PR-E2 [optional for first baseline]
  ├─ PR-F1: Eval v2 Deterministic Scorers         ← depends on PR-C
  └─ PR-F2: Evidence-Gated Eval v2 Seed Corpus    ← depends on PR-C [independently evidence-gated]

Wave 3 (stacked on Wave 2)
  └─ PR-G: Eval v2 Runners (E0–E4 + baseline-v0.8 vs. hardened-v0.8)
                                                  ← depends on PR-F1, PR-F2 (plus baseline-v0.8 & PR-E2)
```

---

## 3. PR Scope & File Ownership

| PR | Branch | Required? | Scope | Owned Files |
| --- | --- | --- | --- | --- |
| **PR-0** | `feature/ai-design` | Required | Merge design docs, eval v2 spec, plan, and updated `AGENTS.md` Engineering Principles into `main` so Wave 1 branches start with latest rules. Tag `baseline-v0.8` on `main`. | Existing `feature/ai-design` commits + `docs/eval-v2-plan.md` *(exclude unstaged `README.md` link)* |
| **PR-A** | `feat/lootdrop-hardening` | Required | HTML fallback respects `deps.fetcher`/`deps.useCache`; in-flight dedup on `getArticles`/`getDatabaseStats`/`getExploreCount`; bounded monotonic TTL cache + normalized keys; `parseStats` regex fixes; string caps & `avgLifespan` guard; cancel non-2xx/3xx `res.body` + fatal UTF-8. | `src/loot-drop/site.ts`, `src/loot-drop/site-json.ts`, `tests/unit/site-json.test.ts`, `tests/unit/core.test.ts` |
| **PR-B** | `fix/eval-v1-gate` | Essential | Fix `evaluateRegression()` false passes: reject `NaN`/`Infinity`/out-of-range coverage & `judgeAlignment`; reject duplicate/unknown IDs; require `REGRESSION_SLICE` completeness; prevent vacuous `internalNullRate: 1`; catch duplicate readiness entries; compare thresholds **before** rounding; distinguish `statsUnavailable`. | `tests/eval/eval-regression.ts`, `tests/eval/eval-regression.test.ts` |
| **PR-C** | `feat/eval-v2-rubrics-schema` | Required | Freeze v2 taxonomy, per-cause schema, temporal-contamination source metadata, run-provenance schema, grading rubrics, **and an executable Zod validator** (using existing `zod` dependency) with unit tests. | `eval/rubrics/v2/metrics.md`, `eval/rubrics/v2/grading.md`, `eval/schema/case.schema.json`, `eval/schema/run-metadata.schema.json`, `eval/schema/validate.ts`, `tests/eval/schema.test.ts` |
| **PR-D** | `feat/telemetry-emitter` | Optional for 1st baseline | Zero-dependency opt-in JSONL telemetry (`FALSIFY_TRACE_FILE`, off by default) with allowlisted fields and safe error handling. | `src/domain/telemetry.ts`, `tests/unit/telemetry.test.ts` |
| **PR-E1** | `fix/domain-scoring-privacy` | Required | `plan()` implicit-name & empty-`norm` bugs; single `SMALL_SAMPLE_THRESHOLD`; `research()`/`assess()` trim & `status` parity; `assess()` privacy note / `proposalName` guard; `sanitizeWarnings()` dead branch & `enrichmentWarnings` separation; `coveragePercent: 100` vs `score: null` and normalized-base consistency; invoke `plan()` once in REST; `unitCost: -0`. | `src/domain/research.ts`, `src/domain/prebuild-scoring.ts`, `src/domain/scoring.ts`, `src/domain/schemas.ts`, `src/rest/contract.ts`, `tests/unit/rest-contract.test.ts`, `tests/unit/prebuild-scoring.test.ts` |
| **PR-E2** | `fix/transport-security-parity` | Required | `/mcp` strict `content-type`/`content-encoding`/fatal UTF-8/rate-limit/error envelope/`413` drain + `connection: 'close'`; `server.ts` empty `Origin:`/`Host` validation & `cache-control: no-store`; `rest.ts` `charset` quote parsing & `415` `connection: 'close'`; `createDedupeReader` slug key + wiring in `server.ts`; abort upstream fetches on disconnect. | `src/server.ts`, `src/rest/rest.ts`, `src/mcp/mcp.ts`, `tests/api/rest-http.test.ts`, `tests/integration/sdk.test.ts` |
| **PR-E3** | `feat/telemetry-wiring` | Optional for 1st baseline | Wire all 5 JSONL spans (`transport.request`, `domain.plan`, `lootdrop.bundle`, `lootdrop.html_fallback`, `domain.assess`). **Explicitly owns Loot Drop + domain + transport files** for this step. | `src/loot-drop/site.ts`, `src/loot-drop/site-json.ts`, `src/domain/research.ts`, `src/rest/rest.ts`, `src/mcp/mcp.ts`, `src/server.ts`, `tests/unit/telemetry.test.ts`, `tests/api/rest-http.test.ts` |
| **PR-F1** | `feat/eval-v2-scorers` | Required | Deterministic metric calculators (`Precision@5`, `Recall@5`, `nDCG@5`, `Macro F1`, `unsupported attribution rate`, `citation validity`, temporal-filter checker, SHA-256 manifest builder) + unit tests. | `eval/scorers/*.ts`, `tests/eval/scorers.test.ts` |
| **PR-F2** | `data/eval-v2-seed-corpus` | Required *(evidence-gated)* | Independently evidence-gated dataset curation: migrate existing 29 cases into v2 Zod-validated schema (explicitly flagging missing sources/`assessment_cutoff`), entity-level 60/40 split across `dev.jsonl`, `held_out.jsonl`, `controls.jsonl`, `manifest.json`. Never fabricate unsupported causes or sources. | `eval/datasets/v2/*` |
| **PR-G** | `feat/eval-v2-runners` | Required | Controlled runners for `E0–E4` (backtest & live-search modes) stamping model+release, prompt SHA, scoring SHA, and corpus SHA — **including explicit run comparing Original `v0.8` (`baseline-v0.8`) vs. Hardened `v0.8`**. | `eval/runners/*.ts`, `eval/runs/README.md`, `tests/eval/runners.test.ts` |

---

## 4. Independent Adversarial Verification Contract

Every PR gets a dedicated adversarial checker subagent with **zero dependency on the builder's account of what works**. Before any PR is opened/merged, the checker must independently:

1. **Inspect the implementation directly against the spec** (verify acceptance criteria and invariants from code, not the builder's summary).
2. **Write or execute independent adversarial tests** covering edge cases, boundary conditions, malformed inputs, privacy leaks, and error paths.
3. **Audit `git diff` for out-of-scope changes** (confirm only the PR's declared owned files were touched, no unrelated formatting churn, no new dependencies).
4. **Verify MCP/REST parity** wherever domain, schema, warning, error, or transport behavior is affected.
5. **Report all unresolved findings before merge** (any unresolved High or Medium finding blocks auto-merge until fixed and re-verified).

---

## 5. Orchestrator Execution Playbook (Gemini Neon High / Multi-Agent Ready)

This plan is structured so an orchestrator (e.g., **Orchestrator (Neon)** / **Gemini Neon (High)** coordinating parallel subagents) can execute each wave deterministically without hidden context.

### 5.1 Execution Order & Hard Gates

| Step | Action | Entry Gate | Exit Gate |
| --- | --- | --- | --- |
| **Wave 0** | Commit `docs/eval-v2-plan.md` (+ changelog), merge `feature/ai-design` → `main`, create immutable tag `baseline-v0.8` on resulting `main`, push tag. | Explicit owner approval | `PR-0` merged; `git rev-parse baseline-v0.8` equals `origin/main` SHA; `AGENTS.md` on `main` |
| **Wave 1** | Spawn **4 parallel builders** in isolated workspaces (`Workspace: "share"` or `"branch"`), all based on `baseline-v0.8` (`main`): `PR-A`, `PR-B`, `PR-C`, `PR-D`. As each finishes, spawn its **independent adversarial checker** (read-only, fresh context — never fork from the builder). | Wave 0 exit gate | Each PR passes checker (`0` unresolved High/Medium), `format:check && lint && npm test && changelog:check`, and GitHub CI → merge `PR-A`, `PR-B`, `PR-C`, `PR-D` to `main` |
| **Wave 2** | Create stacked branches from latest `main`: run **`PR-E1`**, **`PR-F1`**, and **`PR-F2`** in parallel. After `PR-E1` merges, run **`PR-E2`** (base: `main` or stacked on `PR-E1`). After `PR-E2` merges (and if `PR-D` merged), optionally run **`PR-E3`**. Each PR gets its own fresh adversarial checker. | Wave 1 PRs merged | All required Wave 2 PRs pass checker + CI + merge; `PR-F2` passes `eval/schema/validate.ts` with zero entity overlap across splits |
| **Wave 3** | Build **`PR-G`** (stacked on merged Wave 2): run **Original `v0.8`** (`baseline-v0.8` detached worktree) and **Hardened `v0.8`** (current `main`) against the frozen `eval/datasets/v2/` SHA-256. Spawn fresh adversarial checker. | `PR-E2`, `PR-F1`, `PR-F2` merged | Comparison report committed under `eval/runs/`; checker confirms `held_out.jsonl` untouched by tuning and corpus SHA-256 matches `manifest.json` |

### 5.2 Subagent Brief Contract (Pass Verbatim, Zero Implicit Context)

Every **Builder** subagent brief must specify:
- `pr_id`, `branch`, `base_ref` (exact branch/tag SHA)
- `owned_files` (exact allowlist) and `forbidden_files` (everything else, plus `README.md` unstaged link if present, `tests/scaffold/*`, `CHANGELOG.md`/`PROMPT_CHANGELOG.md` except via `npm run changelog`)
- `scope` and concrete acceptance criteria copied from Section 3
- `verification`: `npm run format:check && npm run lint && npm test` (note Node 22 quoted test globs from `AGENTS.md`)
- `constraints`: zero new dependencies, 100% offline tests, explicit `.ts` imports, no LLM-as-a-judge / DeepEval

Every **Independent Adversarial Checker** subagent brief must be launched in a **fresh context** (do **not** forward the builder's prose summary — pass only the spec section, `base_ref`, and PR diff/branch) and must return:
```text
VERDICT: PASS | BLOCKED
SCOPE_CHECK: OK | OUT_OF_SCOPE (<file list>)
PARITY_CHECK: N/A | PASS | FAIL (<details>)
TESTS_EXECUTED: <exact commands + pass/fail counts>
FINDINGS:
  - [HIGH|MEDIUM|LOW] <file>:<line> — <concrete repro + expected vs actual>
```

### 5.3 Orchestrator Stop & Escalation Rules
- **Stop immediately** and escalate to the owner if: a PR requires a new dependency, a CI/workflow change, a mutation to `baseline-v0.8`, a mutation to frozen `eval/datasets/v2/` after hashing, or a checker reports `BLOCKED` twice on the same finding.
- **Auto-merge policy:** merge only with `gh pr merge <num> --merge` (per `AGENTS.md`) after `VERDICT: PASS` **and** all required GitHub checks report green.
- **No silent edits:** never touch unrelated working-tree files (`README.md` unstaged edit if present), and always run `npm run changelog` + commit `chore(changelog): update generated changelogs` before pushing.

