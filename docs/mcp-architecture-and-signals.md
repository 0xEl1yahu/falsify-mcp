# MCP Architecture, Signal Usage & Request Flow

> **Status:** Reference snapshot documenting the current `v0.8` implementation on `feature/ai-design`. See [loot-drop-signals.md](loot-drop-signals.md) for the earlier `2026-12-28` raw inventory of `loot-drop.io`.

---

## 1. Loot Drop Signals: Implemented vs. Unused

[loot-drop-signals.md](loot-drop-signals.md) reflects the earlier `2026-12-28` snapshot before [site-json.ts](../src/loot-drop/site-json.ts) was built. Below is what the code **actually** uses today.

### Already Implemented (`src/loot-drop/site-json.ts` & `src/loot-drop/site.ts`)
- **`/data/product-type-articles.json` *(primary source)*:** `generatedAt` (`staticSnapshotDate`), `meta.count`, `meta.codBreakdown` (`sharesPercent`), `meta.totalBurnedFormatted` (`capital`), `meta.avgLifespan` (`averageYears`), `foundersPlaybook` (`redFlags` max 4, `metricsToWatch` max 4, `keyTakeaways` max 3), and `relatedTypes` (max 3).
- **`/api/database-stats`:** `topCauses` filtered strictly to the 7 canonical causes (`globalBaseline`, `globalCanonicalTotal`; dirty prose row dropped with a warning). Intentionally ignores broken `marketDistribution`.
- **`/api/database-explore?productType=...&pageSize=1`:** fetches `total` (`liveCount`) and computes `freshnessGap = liveCount - stats.failures`.
- **`/deep-dive/<slug>` *(HTML fallback in [site.ts](../src/loot-drop/site.ts))*:** `failures`, `sharesPercent`, `capital`, `averageYears`.
- **`smallSampleWarning`:** flagged when `failures < 40`.
- **`/why-they-fail`:** static link emitted + 5-dimension pre-build rubric and legacy 7-cause rubric copied into code.

### Not Implemented / Still Unused
- From `/data/product-type-articles.json`: `topFunded`, `topSectors`, `peakYears`, `landscape`, `failureAnatomy`, `rebuildOpportunity`.
- From `/api/database-stats`: `totalStartups`, `totalBurned`, `avgLifespan`, `uniqueCountries`, `topSectors`, `topProductTypes`, `failuresByYear`, `scaleDistribution`.
- From `/api/database-explore`: **10-sector fallback** (`sector=...`), keyword search (`q=...`), `country` filter, and individual autopsy rows (`cause_of_death` prose, `total_funding`, `end_year`, `market_potential`, `scalability`, `difficulty`).
- Intentionally skipped / unextracted: `/api/rebuilds-list` (AI-generated pitches), `/dashboard` charts, `/insights` Kaplan-Meier survival curves, `/why-they-fail` Sector Danger Matrix & cascades, `/lists` Top 10s, `/ideas` votes, and `/startup/<slug>` pages.

---

## 2. Logic Ownership Map

| Layer | File(s) | Owns |
| --- | --- | --- |
| Research method | [prompt.md](../prompt.md) | Instructions telling the host how to research, run shutdown checks, and pick a verdict |
| Process / transport | [server.ts](../src/server.ts) | stdio vs `--http`, loopback `Host`/`Origin` guard, startup rate limiters, dispatch |
| MCP adapter | [mcp.ts](../src/mcp/mcp.ts) | Registers `falsify_assessment`, `research_idea`, `score_assessment`; wraps JSON in MCP text + `method` |
| REST adapter | [rest.ts](../src/rest/rest.ts), [contract.ts](../src/rest/contract.ts) | Route/method match, rate-limit check, 1 MB UTF-8 body reader, ID mapping, warning sanitization |
| Shared schemas | [schemas.ts](../src/domain/schemas.ts) | Zod input rules shared by MCP and REST |
| Workflow / planning | [research.ts](../src/domain/research.ts) | `plan()` (name stripping, query filtering), `guidance()`, `research()`, `assess()` |
| Scoring / rubrics | [prebuild-scoring.ts](../src/domain/prebuild-scoring.ts), [scoring.ts](../src/domain/scoring.ts) | 5-dim rubric, weighted/unweighted scores, coverage & range, internal exclusions, pricing |
| Loot Drop client | [site-json.ts](../src/loot-drop/site-json.ts), [site.ts](../src/loot-drop/site.ts) | HTTP fetches, timeouts, 15m TTL caches, in-flight dedup (`site.ts`), HTML fallback |

---

## 3. End-to-End Chain: Prompt → Request → Output via MCP

```text
User prompt
  → [1] Host LLM interprets prompt & builds JSON args     (~1–10s, client-side)
  → [2] research_idea (stdio / POST /mcp)
        ├─ Zod parse + plan()                            (<1 ms)
        └─ guidance() → readCategoryBundle() (parallel):
             ├─ product-type-articles.json               (12s max timeout; <1 ms cached)
             ├─ /api/database-stats                      (3s soft timeout; <1 ms cached)
             └─ /api/database-explore?pageSize=1         (3s soft timeout; <1 ms cached)
                (+ optional 2nd explore call if meta.name differs: 3s max)
                (if primary JSON fails/missing → HTML fallback: 12s max timeout)
        → returns queries, priorities, rubric, enrichments
        Total step [2]: <5 ms warm cache · ~0.3–1.5s typical cold · ~12–24s worst-case fallback
  → [3] Host performs web searches & shutdown check      (~5–60s, client-side)
  → [4] score_assessment(category, answers, ...)
        ├─ Zod parse + guidance() (usually warm cache)   (<1 ms; or local excerpt parse <1 ms)
        └─ prebuildRiskIndex() + opportunity/pricing     (<1 ms)
        Total step [4]: ~1–5 ms (if cache warm)
  → [5] Host synthesizes stop/narrow/test/build verdict  (~2–15s, client-side)
```

---

## 4. How MCP Translates NLP → Structured Request & Uses Context

**The MCP server itself does zero NLP or LLM parsing.** It only exposes typed Zod schemas and the [prompt.md](../prompt.md) instructions.

- **The host AI client** (Claude, Codex, Antigravity, ChatGPT) translates the user's natural-language prompt and conversation context into structured JSON arguments (`idea`, `kind`, `proposalName`, up to 4 generic `terms`, optional `category`).
- **Falsify's code** then applies deterministic rules to that JSON:
  1. **Privacy / name stripping (`plan()`):** strips `proposalName` (or an implicit capitalized leading name like `"Acme helps..."`) from derived search terms, rejects categories containing the proposal name, lowercases, removes stop words and tokens containing `:`, `/`, or `@`, and caps at 4 queries.
  2. **Category resolution (`guidance()`):** converts `category` into a Loot Drop slug via `categoryUrl()`, enforces exact URL match on `categoryEvidence`, and gracefully falls back to `html` or `partial`.
  3. **Rubric & prioritization:** returns the exact 5 dimensions sorted by historical share so the host carries that structure into its web searches and its follow-up `score_assessment` call.
