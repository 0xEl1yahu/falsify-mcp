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
