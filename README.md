# Falsify • v0.8

**An evidence-first pre-build falsification server for product and feature ideas.**

Falsify helps founders, PMs, and coding agents answer one question before writing code: *what evidence would prove this idea is worth narrowing, testing, building, or walking away from?* It pairs historical startup-failure base rates from [Loot Drop](https://www.loot-drop.io) with live web research performed by your MCP host to produce calibrated `stop` / `narrow` / `test` / `build` verdicts.

Falsify does **not** predict failure probabilities, fabricate internal operating metrics, or crawl rebuild pitches. Historical category shares guide *what to look at first*; current public evidence decides the verdict.

## How it works

```text
1. research_idea(idea, kind, terms, category)
      │  returns 5 pre-build dimensions, advisory Loot Drop weights,
      │  playbook context, freshness/small-sample warnings & public queries
      ▼
2. Host web search (Codex, Claude, Antigravity, …)
      │  checks buyer pain, paid/OSS/DIY alternatives, pricing, and at least
      │  one dedicated incumbent shutdown / post-mortem search
      ▼
3. score_assessment(category, answers, opportunity?, unitCost?)
      │  scores supplied evidence (0, 1, 2, or null) across the 5 dimensions
      ▼
   Weighted + unweighted diagnostic, coverage range & calibrated verdict
```

The five externally verifiable pre-build dimensions are:

1. `Market Crowding & Differentiation` (Competition)
2. `Buyer Pain & Switching Urgency` (No Market Need)
3. `Structural Unit Economics` (Unit Economics)
4. `Technical & Distribution Feasibility` (Product/Tech Failure)
5. `Legal & Regulatory Exposure` (Legal/Regulatory)

Internal-only failure causes (`Ran Out of Cash` and `Team/Founder Conflict`) cannot be inferred from public category rates and are always reported as unassessed internal risks requiring founder-supplied operating metrics.

- **Research method:** [`prompt.md`](prompt.md) (versioned in [`PROMPT_CHANGELOG.md`](PROMPT_CHANGELOG.md))
- **Fallback when direct Loot Drop access fails:** the host can open the returned `categoryUrl`, copy the failure count and percentage rows into `categoryEvidence` (`url` + `excerpt`), and retry. Host-supplied excerpts are validated and labeled `host-excerpt`. If both paths fail, continue the web investigation unweighted.
- **Calibrated verdicts:** `stop` requires a direct precedent that shut down for structural reasons with no differentiating wedge; profitable indie/bootstrapped niches can still warrant `test` or `build` even when incumbents exist.

## Requirements & Setup

Node.js **22.18+**. From a permanent checkout run:

```sh
npm install
npm test
```

The official MCP TypeScript SDK handles protocol negotiation, Zod validation, and transports; Node executes the erasable TypeScript directly with no build step. The stdio server starts on demand—no background process is needed.

## Connect

**Single workspace:** run `node setup.mjs` in this directory to write project configs with absolute paths for this machine (refuses to overwrite conflicting entries).

**Across projects (user scope):** run the desired commands from this directory after checking for any existing `falsify` entry:

```sh
sh connect.sh claude
sh connect.sh codex
sh connect.sh antigravity
```

Restart clients and verify with `claude mcp get falsify`, `codex mcp get falsify`, and Antigravity's `/mcp`.

- **Claude Desktop / Antigravity IDE:** merge the `falsify` entry printed by `setup.mjs` into `mcpServers` in your developer/MCP settings without removing existing entries.
- **ChatGPT Desktop / Codex:** share the Codex configuration.
- **ChatGPT web (loopback HTTP):** run `node server.mjs --http` (respects `PORT`, defaults to `http://127.0.0.1:8765/mcp`). This exposes a stateless Streamable HTTP JSON POST endpoint accepting only loopback `Host` values and no `Origin` header. Connect through a private OpenAI Secure MCP Tunnel or access-controlled gateway; never expose this unauthenticated listener publicly. `Ctrl-C` stops HTTP.

**One-step macOS registration:** `sh install.command` registers user-scoped stdio entries with `claude`, `codex`, and `agy` on `PATH` and merges the Claude Desktop entry with a local backup (skipping matching entries and refusing conflicts).

**Remove registrations:** `claude mcp remove falsify -s user`, `codex mcp remove falsify`, and `agy mcp remove falsify`.

Docs: [Claude](https://code.claude.com/docs/en/mcp) · [Codex/ChatGPT](https://developers.openai.com/codex/mcp/) · [Antigravity](https://antigravity.google/docs/mcp/?tab=cli) · [Private tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)

## Repository Layout

```text
server.mjs               Entry point (stdio default, --http for loopback Streamable HTTP)
prompt.md                MCP prompt / research methodology
src/
  server.ts              Process startup, local access checks & transport dispatch
  domain/                Core types, pre-build & legacy scoring, research workflow
  loot-drop/             Loot Drop JSON client, HTML fallback & 15m TTL cache
  mcp/                   MCP server, tool/prompt registration & Zod schemas
  rest/                  In-progress REST API layer & routes/ scaffolding
tests/
  unit/                  Domain, Loot Drop parser, prompt & harness tests
  integration/           MCP SDK end-to-end tests
  api/                   Dedicated folder for upcoming REST API endpoint tests
  eval/                  Offline v0.8 evaluation regression gate
  scaffold/              Intentional starter tests for learning exercises (excluded from npm test)
  live.ts                Manual live stdio smoke check
scripts/
  generate-changelogs.mjs  Deterministic git-history changelog generator
experiments/             Corpus, fixtures, scripts & evaluation artifacts
docs/superpowers/        Design specs and implementation plans
```

## Development & Checks

| Command | Purpose |
| --- | --- |
| `npm test` | Typecheck (`tsc --noEmit`) + `unit`, `integration`, `api`, and `eval` suites |
| `npm run test:unit` | Run `tests/unit` |
| `npm run test:integration` | Run `tests/integration` |
| `npm run test:api` | Run `tests/api` |
| `npm run test:eval` | Run `tests/eval` |
| `npm run test:scaffold` | Run starter exercise tests in `tests/scaffold` (expected to fail until completed) |
| `npm run test:live --silent` | Pipe a JSON input object for a live stdio `research_idea` check |
| `npm run typecheck` | Run TypeScript typechecking |
| `npm run lint` | Run ESLint across the repository |
| `npm run format:check` / `format` | Check or apply Prettier formatting |
| `npm run changelog` | Regenerate `CHANGELOG.md` and `PROMPT_CHANGELOG.md` from git history |
| `npm run changelog:check` | Verify generated changelogs match git history (enforced in CI) |

### Automated changelogs

[`CHANGELOG.md`](CHANGELOG.md) and [`PROMPT_CHANGELOG.md`](PROMPT_CHANGELOG.md) are generated deterministically from git history with links to commits and PRs—never edited by hand. Before opening or updating a PR, run `npm run changelog` and commit the updated files. To check automatically before every push, enable the repo hook once:

```sh
git config core.hooksPath .githooks
```

## Local REST API (v1)

Starting `node server.mjs --http` (default `http://127.0.0.1:8765`, overridden by `PORT`) also exposes three loopback-only JSON endpoints alongside `POST /mcp`. Requests must carry a loopback `Host` header (`127.0.0.1` or `localhost`) and no `Origin` header. POST routes require UTF-8 `application/json` (max `1,000,000` bytes) and apply independent fixed-window local rate limits (`20 / 60s` for plans, `40 / 60s` for assessments).

| Method & Path | Purpose |
| --- | --- |
| `GET /v1/framework` | Return the five pre-build rubric entries keyed by stable REST IDs (`market_crowding`, `buyer_pain`, `unit_economics`, `feasibility`, `regulatory`). |
| `POST /v1/research-plans` | Validate a proposal and return public search queries, prioritized dimensions, and optional Loot Drop guidance. |
| `POST /v1/assessments` | Score caller-supplied evidence (`0`, `1`, `2`, or `null`) with coverage percentage, possible range, and optional pricing/opportunity points. |

The caller (founder, script, or agent) gathers current web evidence between planning and scoring; there is no saved investigation ID or server-side database. Missing historical shares or partial answers return coverage ranges and `null` weighted scores rather than fabricating data. See the [REST API v1 design spec](docs/superpowers/specs/2026-12-30-falsify-rest-api-design.md) for curl examples and the full error table.

## Roadmap

- **Post-launch diagnostics (`diagnose_operating`):** Future work may evaluate a separate optional `diagnose_operating` MCP tool for post-launch companies with user-supplied internal operating metrics (P&L, unit costs, lost-deal history, and team/runway data).
