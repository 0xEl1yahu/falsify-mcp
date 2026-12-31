# AGENTS.md

Repository guide for coding agents working in `falsify-mcp`.

## Overview & Runtime

- **What this repo is:** Falsify (`v0.8`), an evidence-first pre-build falsification MCP server pairing Loot Drop historical startup-failure base rates with host-driven live web research.
- **Runtime:** Node.js **22.18+**, native ESM (`"type": "module"`), zero build step. Node executes erasable TypeScript directly starting from `server.mjs` → `src/server.ts`.
- **Dependencies:** Keep existing dependencies (`@modelcontextprotocol/sdk`, `zod`) unless explicitly asked to add one.

## Directory Layout & Dependency Direction

Keep dependencies flowing inward from adapters to domain to external I/O:

```text
server.mjs               Entry point (stdio default, --http for loopback Streamable HTTP)
prompt.md                MCP prompt & research methodology
src/
  server.ts              Process startup, local access checks & transport dispatch
  mcp/                   MCP server, tool/prompt registration & Zod schemas
  rest/                  In-progress REST API layer & rate-limit exercise
    routes/              Planned route handlers (framework, research-plans, assessments)
  domain/                Core types, pre-build & legacy scoring, research workflow
  loot-drop/             Loot Drop JSON client, HTML fallback & 15m TTL cache
tests/
  unit/                  Domain, Loot Drop parser, prompt & harness tests
  integration/           MCP SDK end-to-end tests
  api/                   Dedicated folder for REST API endpoint & HTTP contract tests
  eval/                  Offline v0.8 evaluation regression gate
  scaffold/              Intentional starter exercise tests (excluded from npm test)
  live.ts                Manual live stdio smoke check
scripts/
  generate-changelogs.mjs  Deterministic git-history changelog generator
experiments/             Corpus, fixtures, scripts & evaluation artifacts
docs/superpowers/        Design specs and implementation plans
```

- `src/server.ts` dispatches to `src/mcp/` and `src/rest/`.
- Adapters (`src/mcp/`, `src/rest/`) call into `src/domain/`, which uses `src/loot-drop/`.
- Keep `src/domain/` decoupled from HTTP, MCP envelopes, and session state.

## Hard Guardrails

1. **TypeScript & ESM rules:**
   - Use explicit `.ts` extensions on relative imports.
   - Follow `tsconfig.json`: `strict: true`, `erasableSyntaxOnly: true`, `verbatimModuleSyntax: true`.
   - Use `node:test` and `node:assert/strict` (no third-party test frameworks).
   - In `package.json` scripts, quote Node 22 globs (e.g., `node --test 'tests/api/*.test.ts'`) rather than bare directory paths.
2. **Offline test suite:** Keep every test under `tests/unit/`, `tests/integration/`, `tests/api/`, and `tests/eval/` 100% offline using injected category readers or synthetic fixtures.
3. **Preserve scaffolding exercises:** Do **not** solve or modify `src/rest/rate-limit.ts` blanks `A`–`G` or the starter tests under `tests/scaffold/` unless explicitly asked.
4. **Prompt & README invariants (`tests/unit/prompt.test.ts`):**
   - `prompt.md` must stay ≤ 65 lines, list all 5 exact pre-build dimensions without operating polymorphism, include the incumbent shutdown search guardrail and listicle warning, enforce the strict internal-cause boundary, and define calibrated `stop` / `narrow` / `test` / `build` verdicts.
   - `README.md` must contain `v0.8`, an exact `## Roadmap` heading, and mention `diagnose_operating`.
5. **Security & privacy:**
   - Keep HTTP listeners bound to `127.0.0.1` with `Host` and `Origin` checks before routing.
   - Never send proposal names or private details to Loot Drop (only generic category slugs).
   - Never echo proposal text, evidence, stack traces, or raw exception messages in REST errors.
6. **Human-gated PRs:** Do **not** open pull requests autonomously unless the user explicitly instructs you to do so.

## Deterministic Changelogs (Required Before Every PR)

`CHANGELOG.md` and `PROMPT_CHANGELOG.md` are generated strictly from git history—never hand-edit them.

After committing substantive changes:

1. Run `npm run changelog`
2. Stage and commit the updated file(s) as a changelog-only commit:
   ```sh
   git add CHANGELOG.md PROMPT_CHANGELOG.md
   git commit -m "chore(changelog): update generated changelogs"
   ```
3. Run `npm run changelog:check` to confirm exit code `0`.

*(Changelog-only commits touching only `CHANGELOG.md` and/or `PROMPT_CHANGELOG.md` are automatically skipped by the generator so `--check` stays clean.)*

To enable the local pre-push check once per clone:

```sh
git config core.hooksPath .githooks
```

## Verification Checklist

Run before pushing or handing off changes:

```sh
npm run format:check
npm run lint
npm test
npm run changelog:check
git diff --check
```

Note: `npm test` runs `tsc --noEmit` plus `unit`, `integration`, `api`, and `eval` suites, intentionally excluding `tests/scaffold/`.
