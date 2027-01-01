# AGENTS.md

Falsify (`v0.8`): evidence-first pre-build falsification MCP server (Node 22.18+, native ESM, erasable TypeScript run directly via `server.mjs` → `src/server.ts` with zero build step). See `README.md` for architecture and product overview.

## Commands

- **All checks (pre-push):** `npm run format:check && npm run lint && npm test && npm run changelog:check`
- **Typecheck only:** `npm run typecheck`
- **Sub-suites:** `npm run test:unit` · `npm run test:integration` · `npm run test:api` · `npm run test:eval`
- **Single test file:** `node --test tests/unit/core.test.ts`
- **Scaffold exercises (expected to fail until solved):** `node --test tests/scaffold/rest-rate-limit.test.ts`
- **Regenerate changelogs:** `npm run changelog` (check: `npm run changelog:check`; optional hook: `git config core.hooksPath .githooks`)

## Architecture & Invariants

- **Dependency direction:** `src/server.ts` → `src/mcp/` & `src/rest/` → `src/domain/` → `src/loot-drop/`. Keep `src/domain/` free of HTTP/MCP transport details.
- **Generated changelogs:** `CHANGELOG.md` and `PROMPT_CHANGELOG.md` are generated deterministically from git history (`scripts/generate-changelogs.mjs`). After committing substantive changes, run `npm run changelog` and commit them as a changelog-only commit (`chore(changelog): update generated changelogs`) so `changelog:check` stays green.
- **Contract tests:** `prompt.md` and `README.md` invariants are enforced by `tests/unit/prompt.test.ts`.

## Boundaries

- **Always:** use explicit `.ts` extensions on relative imports; keep all `npm test` suites 100% offline via injected readers/fetchers; run verification commands before handing off.
- **Allowed:** agents may run `git merge` and `gh pr merge` (preferring merge commits unless asked to squash) when requested and after CI/verification checks pass.
- **Ask first:** before adding dependencies, changing CI/schemas, or opening a pull request.
- **Never:** hand-edit `CHANGELOG.md` or `PROMPT_CHANGELOG.md`; solve or modify `src/rest/rate-limit.ts` blanks `A`–`G` or `tests/scaffold/*` unless asked; bind HTTP outside `127.0.0.1` or bypass `Host`/`Origin` checks; send proposal names to Loot Drop or echo raw inputs/stack traces in REST errors.

## Known Gotchas (append only on real failures)

- **Node 22 `node --test` directories:** passing a bare directory (`node --test tests/api`) throws `MODULE_NOT_FOUND`. Always use quoted globs (`node --test 'tests/api/*.test.ts'`), which also exit 0 on empty directories.

## Engineering Principles

### 1. Evaluation-Driven Development

Falsify is an evidence-driven research and assessment engine.
Development must be guided by measured improvements rather
than feature accumulation.

- Establish reproducible baselines before changing research
  methods, prompts, scoring algorithms or retrieval strategies.
- Define hypotheses, metrics and acceptance criteria before
  implementing experimental changes.
- Compare new approaches against existing implementations
  using the same evaluation conditions.
- Do not assume that additional data, complexity or features
  improve assessment quality.
- Preserve failed experiments and document their findings.
- Never tune against held-out evaluation data.

### 2. Single Source of Truth

The MCP server and REST API are interfaces to the same
underlying assessment engine.

All domain logic must reside in shared backend modules,
including:

- Research planning and category resolution.
- Data retrieval and normalization.
- Evidence processing and verification.
- Scoring, weighting and ranking.
- Uncertainty and coverage calculations.
- Assessment schemas and validation.

Neither the MCP adapter nor the REST adapter may independently
implement, modify or override domain logic.

Transport-specific concerns, such as routing, serialization,
authentication and rate limiting, belong in their respective
adapters.

### 3. Interface Parity

Given identical normalized inputs, configuration and evidence,
the MCP and REST API must produce equivalent domain results.

- Both interfaces must invoke the same backend functions.
- Both interfaces must use shared schemas and scoring methods.
- Do not introduce interface-specific research heuristics,
  scoring algorithms or data retrieval implementations.
- Differences in host model behaviour or search-provider
  results must be evaluated separately from backend behaviour.
- Add deterministic parity tests for changes affecting both
  interfaces.

A feature is incomplete if it works through one interface
but produces inconsistent results through another.

### 4. Controlled Feature Development

Do not expand functionality without establishing that the
existing research and assessment pipeline is reliable.

Development priorities are:

1. Evaluation quality and reproducibility.
2. Research and assessment accuracy.
3. Backend reliability and interface parity.
4. Product functionality and user experience.

New features must have a defined purpose, measurable success
criteria and appropriate regression tests.

Avoid speculative abstractions, duplicated implementations
and premature architectural expansion.

### 5. Benchmark Governance

Version the evaluation dataset, assessment engine and
evaluation methodology independently.

- Freeze evaluation cohorts before experiments.
- Separate development and held-out cases.
- Prevent temporal contamination and outcome leakage.
- Document changes to metrics, thresholds and grading rubrics.
- When benchmarks change, rerun previous implementations
  against the revised benchmark.
- Never redefine success criteria to conceal regressions.

**Permanent evaluation governance invariants:**

- Ground truth must remain isolated from model-visible inputs
  (including gold risk lists, outcome-revealing case
  identifiers, evaluator annotations and other answer-key
  fields; expose only opaque provider-facing identifiers).
- Historical evaluations must use independently verified,
  frozen evidence snapshots and fail closed when temporal
  provenance is missing, invalid, or unapproved—never trusting
  provider-supplied temporal metadata alone.
- Native baselines must remain independent of the system under
  evaluation.
- Dataset completeness, evidence quality and benchmark
  eligibility must be verified independently.
- Missing or ineligible observations must never be counted as
  successful evaluation results.
- Frozen corpora and historical experiment artifacts must
  remain immutable.

### 6. Product Readiness

The MCP server, REST API and any future product interface
must remain consumers of the same assessment engine.

A standalone product interface is gated on:

- Demonstrated research quality.
- Acceptable regression performance.
- Verified MCP and REST parity.
- Explicit approval from the project owner.

Do not begin product expansion simply because individual
components are technically functional.

### 7. Requirements Traceability and Delivery Completeness

All substantial initiatives must maintain end-to-end
traceability from the original design specification to actual
delivered code, data and artifacts.

- Map every design requirement to an implementation task,
  deliverable, acceptance criterion and verification method
  before execution.
- Explicitly identify any requirement that is deferred,
  excluded or partially addressed.
- Obtain approval before materially narrowing an approved
  design.
- Require independent verification against the original design
  specification, approved implementation plan and actual
  delivered code, data and artifacts.
- Classify each requirement as `complete`, `partial`,
  `missing` or `deferred` before declaring an initiative
  complete.
- Distinguish schema validity, test coverage, implementation
  correctness and actual deliverable completeness.
- Preserve evidence of shortfalls, failed experiments and
  unresolved findings.

Passing CI and merging every planned PR must never, by
themselves, be treated as proof that the original design
requirements have been fulfilled.
