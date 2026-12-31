# Repo Cleanup, Restructure & Deterministic Changelogs Implementation Plan

**Date:** 2026-12-31  
**Branch:** `chore/repo-cleanup-and-rest-prep` (renamed from `feature/rest-api-scaffold`)  
**Related Specs & Plans:**
- [REST API v1 design](../specs/2026-12-30-falsify-rest-api-design.md)
- [REST API v1 implementation plan](2026-12-30-falsify-rest-api.md)
- [Rate-limit exercise](2026-12-30-falsify-rate-limit-exercise.md)

## Goal

Reorganize `src/` and `tests/` around clean architectural and test-type boundaries (including dedicated folders for REST routes and API tests), fix existing lint errors, automate deterministic git-derived changelogs (`CHANGELOG.md` and `PROMPT_CHANGELOG.md`) prior to PRs, and update `README.md` so it clearly explains what Falsify fundamentally is and how it works.

## Constraints

- Preserve all existing runtime behavior, MCP contracts, and offline test assertions.
- Do **not** implement the REST routes or fill in blanks A–G in `rate-limit.ts` as part of this chore—keep the scaffolding exercises intentionally failing on their starting assertions.
- Keep `server.mjs` as the top-level entry point.
- Keep `npm test`, `tsc --noEmit`, `eslint`, and `prettier` strictly passing with zero new dependencies.
- Keep `prompt.test.ts` invariants in `README.md` (`v0.8`, `## Roadmap`, `diagnose_operating`).

---

## Workstream A — `src/` Layer Restructure (Option 2A) & REST Route Scaffolding

Target layout mirroring the dependency direction in the REST API design (`server.ts` → `mcp/` & `rest/` → `domain/` → `loot-drop/`):

```text
src/
  domain/
    types.ts
    scoring.ts
    prebuild-scoring.ts
    research.ts
    # planned: schemas.ts
  loot-drop/
    site.ts
    site-json.ts
  mcp/
    mcp.ts
  rest/
    rate-limit.ts          # existing exercise (blanks A–G left untouched)
    routes/
      .gitkeep             # planned: framework.ts, research-plans.ts, assessments.ts
    # planned: rest.ts, contract.ts
  server.ts                # stays at src/server.ts (server.mjs unchanged)
```

### Tasks
- [ ] Move files with `git mv`:
  - `src/types.ts` → `src/domain/types.ts`
  - `src/scoring.ts` → `src/domain/scoring.ts`
  - `src/prebuild-scoring.ts` → `src/domain/prebuild-scoring.ts`
  - `src/research.ts` → `src/domain/research.ts`
  - `src/site.ts` → `src/loot-drop/site.ts`
  - `src/site-json.ts` → `src/loot-drop/site-json.ts`
  - `src/mcp.ts` → `src/mcp/mcp.ts`
  - `src/rate-limit.ts` → `src/rest/rate-limit.ts`
- [ ] Add `src/rest/routes/.gitkeep`.
- [ ] Update internal relative `.ts` imports across `src/`:
  - `src/server.ts`: `./mcp.ts` → `./mcp/mcp.ts`
  - `src/mcp/mcp.ts`: `./types.ts` → `../domain/types.ts`, `./research.ts` → `../domain/research.ts`, and `new URL('../prompt.md', import.meta.url)` → `new URL('../../prompt.md', import.meta.url)`
  - `src/domain/research.ts`: `./site.ts` → `../loot-drop/site.ts`, `./site-json.ts` → `../loot-drop/site-json.ts`
  - `src/loot-drop/site.ts` & `src/loot-drop/site-json.ts`: `./types.ts` → `../domain/types.ts`
- [ ] Keep `src/rest/rate-limit.ts` blanks A–G untouched.

---

## Workstream B — `tests/` Restructure (Option 1A) + `tests/api/` Folder & npm Scripts

Target layout separating unit, integration, API, eval, scaffold exercises, and manual live smoke tests:

```text
tests/
  unit/
    core.test.ts
    prebuild-scoring.test.ts
    site-json.test.ts
    prompt.test.ts
    harness.test.ts
    # promoted later: rest-rate-limit.test.ts, rest-contract.test.ts
  integration/
    sdk.test.ts
  api/
    .gitkeep               # dedicated folder for REST API endpoint & HTTP contract tests
    # promoted later: rest-http.test.ts
  eval/
    eval-regression.ts
    eval-regression.test.ts
  scaffold/
    rest-http.test.ts      # kept here; update import path only
    rest-rate-limit.test.ts # kept here; update import path only
  live.ts                  # stays at tests/live.ts (npm run test:live)
```

### Tasks
- [ ] Move files with `git mv`:
  - `tests/core.test.ts`, `tests/prebuild-scoring.test.ts`, `tests/site-json.test.ts`, `tests/prompt.test.ts`, `tests/harness.test.ts` → `tests/unit/`
  - `tests/sdk.test.ts` → `tests/integration/sdk.test.ts`
  - `tests/eval-regression.ts`, `tests/eval-regression.test.ts` → `tests/eval/`
- [ ] Add `tests/api/.gitkeep`.
- [ ] Update relative imports and file URLs in all moved and scaffold tests:
  - `tests/unit/prompt.test.ts`: `../prompt.md` → `../../prompt.md`, `../README.md` → `../../README.md`, `../src/types.ts` → `../../src/domain/types.ts`
  - `tests/unit/core.test.ts`, `prebuild-scoring.test.ts`, `site-json.test.ts`: update `../src/...` → `../../src/domain/...` or `../../src/loot-drop/...`
  - `tests/integration/sdk.test.ts`: `../src/mcp.ts` → `../../src/mcp/mcp.ts`, `../src/types.ts` → `../../src/domain/types.ts`
  - `tests/eval/eval-regression.ts` & `eval-regression.test.ts`: `../src/...` → `../../src/domain/...`
  - `tests/scaffold/rest-http.test.ts`: `../../src/prebuild-scoring.ts` → `../../src/domain/prebuild-scoring.ts`
  - `tests/scaffold/rest-rate-limit.test.ts`: `../../src/rate-limit.ts` → `../../src/rest/rate-limit.ts`
- [ ] Update `package.json` scripts (use directory targets so an empty `tests/api/` does not break shell globbing):
  - `test:unit`: `node --test tests/unit`
  - `test:integration`: `node --test tests/integration`
  - `test:api`: `node --test tests/api`
  - `test:eval`: `node --test tests/eval`
  - `test:scaffold`: `node --test tests/scaffold`
  - `test`: `npm run typecheck && node --test tests/unit tests/integration tests/api tests/eval` (explicitly excludes `tests/scaffold/`)
  - Keep `test:live`: `node tests/live.ts`
  - Remove or update obsolete flat scripts (`test:core`, `test:sdk`, `test:harness`).
- [ ] Sync paths and promotion instructions in:
  - `docs/superpowers/plans/2026-12-30-falsify-rest-api.md`
  - `docs/superpowers/plans/2026-12-30-falsify-rate-limit-exercise.md`
  - Target promotions: `tests/scaffold/rest-http.test.ts` → `tests/api/rest-http.test.ts`, `tests/scaffold/rest-rate-limit.test.ts` → `tests/unit/rest-rate-limit.test.ts`, plus `src/rest/*` and `src/domain/*` references.

---

## Workstream C — Lint, CI & Repo Hygiene

### Tasks
- [ ] Fix the 4 existing ESLint errors:
  - `src/loot-drop/site-json.ts` (preserve `cause` on rethrown errors at original lines 78 & 107, matching `src/loot-drop/site.ts`)
  - `tests/eval/eval-regression.test.ts` (remove unused `_omitted` destructuring at original line 105)
  - `experiments/scripts/run-codex-slice.mjs` (comment or handle empty `catch` block at line 41)
- [ ] Add `.vscode/` to `.gitignore` (unless shared workspace settings should be committed).
- [ ] Decide on untracked `docs/loot-drop-signals.md` (commit as investigatory reference doc or leave untracked).
- [ ] Update `.github/workflows/ci.yml`:
  - Add `fetch-depth: 0` on `actions/checkout@v4` so full git history is available for changelog generation/checks.
  - Add `npm run lint`.
  - Add `npm run changelog:check`.

---

## Workstream D — Deterministic Changelogs & Pre-PR Automation

### Design
Use a zero-dependency Node 22 ESM script (`scripts/generate-changelogs.mjs`) that reads `git log` deterministically—no agent-authored changelog prose, guaranteed reproducible in CI and locally.

- **Repo URL discovery:** Derive GitHub URL from `git remote get-url origin` (normalized to `https://github.com/0xEl1yahu/falsify-mcp`).
- **Commit/PR linking:** Extract PR numbers from `Merge pull request #N` or `(#N)` in commit subjects and link them to `<repoUrl>/pull/N`; link commit hashes to `<repoUrl>/commit/<sha>`.
- **Self-referential commit exclusion:** Exclude commits whose changed files are exclusively `{CHANGELOG.md, PROMPT_CHANGELOG.md}` so committing regenerated changelogs never invalidates `changelog:check` on the very next check.
- **Outputs:**
  - `CHANGELOG.md` — full repo history ordered newest-first, grouped by date (or release/merge boundary), with commit link, PR link (when present), and subject.
  - `PROMPT_CHANGELOG.md` — derived from `git log --follow -- prompt.md`, assigning sequential prompt revision numbers (`v1`..`vN`), date, commit link, PR link (when present), commit subject, and line diffstat (`+X / -Y`).
- **Modes:**
  - Default: writes `CHANGELOG.md` and `PROMPT_CHANGELOG.md`.
  - `--check`: compares generated content against files on disk; exits non-zero with instructions to run `npm run changelog` if either file is out of date or missing.

### Tasks
- [ ] Create `scripts/generate-changelogs.mjs`.
- [ ] Add `package.json` scripts:
  - `"changelog": "node scripts/generate-changelogs.mjs"`
  - `"changelog:check": "node scripts/generate-changelogs.mjs --check"`
- [ ] Add `.githooks/pre-push` (executable) running `npm run changelog:check` so developers catch stale changelogs before pushing a PR branch (opt-in locally via `git config core.hooksPath .githooks`).
- [ ] Enforce `npm run changelog:check` in `.github/workflows/ci.yml` on every PR.
- [ ] Run `npm run changelog` once to generate initial `CHANGELOG.md` and `PROMPT_CHANGELOG.md` (capturing the 8 existing `prompt.md` revisions `v1`–`v8`).

---

## Workstream E — `README.md` Rewrite

### Goals
- Lead with a crisp explanation of **what Falsify fundamentally is**: an evidence-first pre-build falsification server that pairs Loot Drop historical startup-failure base rates with host-driven live web research to produce calibrated `stop` / `narrow` / `test` / `build` verdicts—never predicting failure probabilities or fabricating internal metrics.
- Add a clear **How it works** walkthrough / diagram:
  `research_idea` → host web search across 5 externally verifiable pre-build dimensions + incumbent shutdown check → `score_assessment` → weighted & unweighted diagnostic + calibrated verdict.
- Keep **Connect**, **One-step macOS registration**, and **ChatGPT web HTTP (`PORT` override)** sections concise and accurate.
- Document the new repo structure (`src/domain`, `src/loot-drop`, `src/mcp`, `src/rest`, `tests/unit`, `tests/integration`, `tests/api`, `tests/eval`, `tests/scaffold`).
- Document all dev/test/quality commands (`npm test`, `test:unit`, `test:integration`, `test:api`, `test:eval`, `test:scaffold`, `test:live`, `lint`, `format:check`, `typecheck`, `changelog`, `changelog:check`) and the opt-in `.githooks` pre-push setup.
- Link `CHANGELOG.md` and `PROMPT_CHANGELOG.md`.
- Preserve `prompt.test.ts` invariants (`v0.8`, `## Roadmap`, `diagnose_operating`).
- Mention the **in-progress local REST API v1** in `## Roadmap` with links to the design spec and implementation plan (without advertising `/v1/*` routes as live yet).

---

## Verification Plan

Once all five workstreams are executed:

1. `npm run format:check` — all matched files use Prettier code style.
2. `npm run lint` — 0 errors, 0 warnings.
3. `npm test` — `tsc --noEmit` + `tests/unit`, `tests/integration`, `tests/api`, `tests/eval` all pass (with `tests/scaffold/` excluded).
4. `npm run changelog:check` — exits 0 after initial generation.
5. Scaffold smoke checks (expected intentional first failures still intact):
   - `node --test tests/scaffold/rest-rate-limit.test.ts` → fails on `Fill in A`
   - `node --test tests/scaffold/rest-http.test.ts` → fails on `404` vs `200` for `GET /v1/framework`
6. `git diff --check` and `git status -sb` — no whitespace errors, no stray files.
