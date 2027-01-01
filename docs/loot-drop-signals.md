# Loot Drop Signals & Dataset Inventory

> **Status:** Investigatory reference only (snapshot captured 2026-12-28). No code has been changed to consume the unused signals listed below.

This document catalogs every public dataset, JSON/API endpoint, page, analytical module, and data-quality caveat found on `https://www.loot-drop.io` (1,035 sitemap URLs + frontend JS bundles), compared against what `falsify-mcp` currently uses.

---

## 1. Currently Used by `falsify-mcp`

| Source | Extraction Method | Fields Used | Where in Code |
| :--- | :--- | :--- | :--- |
| `/deep-dive/<slug>` | HTML scrape via `parseStats` | `failures`, `sharesPercent`, `capital`, `averageYears` | [src/site.ts](../src/site.ts) |
| `/why-they-fail` | Static copy (link emitted at runtime) | 7 antipattern names, questions, and `0 / 1 / 2` rubric levels | [src/scoring.ts](../src/scoring.ts), [src/research.ts](../src/research.ts) |

*(Rebuild crawling was intentionally removed in commit `6b794bb`.)*

---

## 2. Unused Structured Endpoints & JSON Files

All four endpoints below returned `HTTP 200` publicly with no authentication required.

### 2.1 `/api/database-stats` (Live Global Aggregate)
- **Live scope:** `totalStartups: 1749`, `totalBurned: 535377014047` (\$535.38B), `avgLifespan: 5.38`, `uniqueCountries: 49`.
- **Available fields:**
  - `topSectors` (top 8 counts): Communication Services (`447`), Consumer (`417`), Information Technology (`408`), Financials (`157`), Industrials (`146`), Health Care (`104`), Real Estate (`44`), Utilities (`14`).
  - `topProductTypes` (top 8 counts): Marketplace (`347`), SaaS (B2B) (`325`), Social Media (`135`), Mobile App (`130`), Financial & Fintech (`109`), SaaS (B2C) (`102`), EdTech (`80`), Consumer Electronics (`78`).
  - `topCauses` (global baseline across 1,747 canonical rows; excludes 1 dirty row and 1 unlisted/missing):

    | Cause | Count | Share of Canonical (1,747) |
    | :--- | ---: | ---: |
    | Competition | 901 | 51.57% |
    | Unit Economics | 269 | 15.40% |
    | Ran Out of Cash | 205 | 11.73% |
    | No Market Need | 203 | 11.62% |
    | Legal/Regulatory | 86 | 4.92% |
    | Product/Tech Failure | 70 | 4.01% |
    | Team/Founder Conflict | 13 | 0.74% |

  - `failuresByYear` (`2016`–`2027`): `2016: 93`, `2017: 112`, `2018: 129`, `2019: 154`, `2020: 135`, `2021: 131`, `2022: 126`, `2023: 157`, `2024: 203`, `2025: 102`, `2026: 21`, `2027: 1`.
  - `scaleDistribution` (`1`–`5`, sums to `1,749`): `1: 28`, `2: 958`, `3: 614`, `4: 142`, `5: 7`.
  - `marketDistribution` (`1`–`5`): all `0` *(broken — see Section 4)*.

### 2.2 `/api/database-explore` (Paginated Autopsy Records)
- **Pagination:** `page`, `pageSize` (default `25`), `total` (`1749`).
- **Query params:** `q`, `sector`, `productType`, `country`, `cause`.
- **Row fields:** `id`, `name`, `sector`, `product_type`, `total_funding`, `end_year`, `country`, `primary_cause_of_death`, `cause_of_death` (long-form prose), `market_potential`, `scalability`, `difficulty`, `views`.
- **`options` taxonomy:**
  - **10 sectors:** `Communication Services`, `Consumer`, `Energy`, `Financials`, `Health Care`, `Industrials`, `Information Technology`, `Materials`, `Real Estate`, `Utilities`.
  - **23 product types:** `Aerospace`, `AI`, `Biotech`, `Blockchain/Crypto`, `Browser Extension`, `CleanTech`, `Consumer Electronics`, `Cybersecurity`, `Developer Tools`, `EdTech`, `Financial & Fintech`, `Hardware`, `Interactive`, `IoT`, `Marketplace`, `Medical`, `Mobile App`, `Personal Care`, `Robotics`, `SaaS (B2B)`, `SaaS (B2C)`, `Social Media`, `Wearables`.
  - **36 countries** (includes `"UK / Portugal"` and `"Unknown"`).
  - **7 canonical causes:** `Competition`, `Legal/Regulatory`, `No Market Need`, `Product/Tech Failure`, `Ran Out of Cash`, `Team/Founder Conflict`, `Unit Economics`.

### 2.3 `/api/rebuilds-list` (Paginated Rebuild Concepts & Lessons)
- **Pagination & filters:** same as `/api/database-explore`, plus `marketPotential`.
- **Extra row fields:**
  - `pivot_idea`: `{ name, concept, mvpSteps, techStack, monetization }`.
  - `the_loot`: array of ~8 tactical takeaway strings per startup.

### 2.4 `/data/product-type-articles.json` (Structured Category Playbooks)
- **Snapshot:** `generatedAt: "2026-02-12T20:46:44.988Z"`, `totalStartups: 1670`, `totalBurnedFormatted: "$516B"`, `skippedTypes: []`.
- **Structure:** Object map keyed by all **23** product-type slugs (`saas-b2b`, `saas-b2c`, `mobile-app`, `developer-tools`, `ai`, `interactive`, `blockchain-crypto`, `marketplace`, `social-media`, `edtech`, `medical`, `wearables`, `robotics`, `consumer-electronics`, `biotech`, `personal-care`, `financial-fintech`, `cleantech`, `hardware`, `aerospace`, `browser-extension`, `iot`, `cybersecurity`).
- **Fields per category:**
  - `meta`: `name`, `slug`, `icon`, `count`, `totalBurned`, `totalBurnedFormatted`, `avgLifespan`, `codBreakdown` (`{ cause, count, percentage }[]`), `topFunded` (`{ id, name, totalFunding, causeOfDeath, startYear, endYear }[]`), `topSectors` (counts), `peakYears` (counts).
  - `landscape`: `{ body }`.
  - `failureAnatomy`: `{ overview, perCause }`.
  - `rebuildOpportunity`: `{ overview, opportunities }`.
  - `foundersPlaybook`: `{ keyTakeaways, redFlags, metricsToWatch }`.
  - `relatedTypes`: `{ slug, reason }[]` (adjacent categories + rationale).

---

## 3. Unused Site Pages, Analytics & Interactive Modules

| Page / Bundle | Unused Signals & Analytics |
| :--- | :--- |
| `/dashboard` (`dashboard-CohJd-83.js`, Plotly + D3) | 6 forensic visualizations: `burn-zone-chart` (*The Burn Zone*), `bottleneck-detector-chart`, `problem-treemap-chart`, `barrier-matrix-chart`, `fatal-flaw-chart` (*Fatal Flaw* flow), `ridgeline-chart` (Time-to-Failure & Funding Density by Category). |
| `/insights` (`insights-B0Wa7SDL.js` + `km-survival-Cgt_KFet.js`) | **Kaplan-Meier survival curves** bucketed by funding tier (`< $1M`, `$1M–$10M`, `$10M–$50M`, `$50M–$500M`, `> $500M`); `failureChart`; cross-industry meta-study patterns (Ecommerce, Health & BioTech, Hardware, Social & Media). |
| `/why-they-fail` (`whyTheyFail-DTpH1xRo.js`, 79 KB) | Beyond the 7 questions already copied: **Sector Danger Matrix**, **Pattern Connections / cascade logic**, Risk Scanner / *The Mirror*, and interactive autopsy traces. |
| `/lists` (`top10data-bqRFPz5T.js`, 173 KB) | **29 curated Top 10 lists** across antipatterns (*The Hallucinations*, *The Bonfires*, *The Civil Wars*, *The Outlaws*, *The Crushed*, *The Lemons*, *The Math Problems*) and verticals (*Fintech Flops*, *Crypto Rugs*, *EdTech Dropouts*, *Biohazards*, *Hardware Bricks*, *SaaS Graves*, *Churn City*, *Social Ghost Towns*, etc.). |
| `/ideas` (`ideas-CPImi91y.js` + Supabase) | Business ideas directory backed by `view_idea_vote_counts` / `idea_votes` (`net_votes`). |
| `/startup/<slug>` (1,000 sitemap URLs; IDs up to `2563`) | Individual autopsy pages: *Failure Analysis*, *Market Analysis (before & today)*, *Startup Learnings*, *Pivot Concept*, *Execution Plan*, *Monetization Strategy*, *Related Startup Failures*, and view counts via `/api/view`. *(Note: `robots.txt` only disallows `/startup.html`, not `/startup/<slug>`.)* |
| `/deep-dive/<slug>` (discarded HTML sections) | *Why Founders Build*, *Biggest Failures*, *What To Build Today*, *Survival Guide*, *Key Takeaways*, *Red Flags to Watch*, *Metrics That Matter*, *Also Study These Categories*. |
| Other utility/editorial routes | `/deep-dives`, `/database-view`, `/rebuilds`, `/story`, `/roadmap`, `/faq`. |

---

## 4. Verified Data-Quality & Freshness Caveats

1. **Static vs. live drift:** `/data/product-type-articles.json` and `/deep-dive/*` are frozen at `2026-02-12` (**1,670** startups, **\$516B**), while live `/api/database-stats` and `/api/database-explore` have **1,749** startups (**\$535.38B**) — a **79-startup gap**:
   - `Developer Tools`: `65` static vs. `71` live (`+6`)
   - `SaaS (B2B)`: `313` static vs. `325` live (`+12`)
   - `AI`: `34` static vs. `34` live
   - `CleanTech`: `16` static vs. `16` live
2. **Dirty `topCauses` row in `/api/database-stats`:** Ahalife's entire long-form prose post-mortem is stored as a `primary_cause_of_death` string (`count: 1`). Any consumer **must** filter strictly to the 7 canonical causes.
3. **Broken `marketDistribution` in `/api/database-stats`:** All 5 buckets (`score: 1..5`) return `count: 0` (likely because `market_potential` is stored as `"low" | "medium" | "high"` strings rather than integers).
4. **Country count mismatch:** `/api/database-stats` reports `uniqueCountries: 49`, whereas `/api/database-explore`'s `options.countries` lists `36` entries (including `"UK / Portugal"` and `"Unknown"`).
5. **Year outlier:** `failuresByYear` includes `"2027": 1`.
6. **Small-sample volatility:** Several categories are small (e.g., `CleanTech: 16`, `AI: 34`), so percentage shares swing noticeably on 1–2 records. Raw counts should be surfaced alongside percentages.

---

## 5. Signal Review Checklist (Suggested Triage)

### High Signal (worth evaluating first)
- [ ] **Replace HTML scraping with `/data/product-type-articles.json`** — eliminates brittle `htmlText` / regex parsing; exposes structured `codBreakdown` (with raw counts), `topFunded`, `peakYears`, `topSectors`.
- [ ] **`foundersPlaybook` (`redFlags`, `metricsToWatch`, `keyTakeaways`) + `relatedTypes`** — feeds category-specific red flags and adjacent categories directly into host web-search queries.
- [ ] **Global baseline comparison from `/api/database-stats` (`topCauses`)** — lets the host contrast a category's share against the all-industry rate (e.g., Developer Tools `Competition` 76.9% vs. 51.57% global baseline).
- [ ] **Live counts & sector fallback via `/api/database-explore`** — closes the 79-startup static drift and adds 10-sector filtering (`Energy`, `Materials`, `Utilities`, etc.) when none of the 23 product types fit cleanly.
- [ ] **Sample-size & freshness metadata** — surface `count` (n) and `generatedAt` / live total so tiny samples aren't over-weighted.

### Medium Signal (situational)
- [ ] **Top funded / matching historical comparables** (`/api/database-explore` filtered by `productType` / `sector` / `q`, sorted or selected by `total_funding` / `end_year`) — gives concrete post-mortems for the host to cross-check against current web evidence.
- [ ] **Funding-tier survival curves / lifespan stats** (`km-survival-Cgt_KFet.js` methodology applied to `/api/database-explore` rows) — helpful context for capital-intensive startups.
- [ ] **Sector Danger Matrix / cascade relationships** from `/why-they-fail` — useful only if extracted cleanly without coupling to frontend bundle hashes.

### Low Signal / Skip (high noise or weak fit)
- [ ] **`/ideas` community votes** (`view_idea_vote_counts`) — reflects browsing interest, not buyer willingness to pay.
- [ ] **`/lists` Top 10 copy** (`top10data-bqRFPz5T.js`) — editorial repackaging of the same underlying records.
- [ ] **`/rebuilds-list` bulk `pivot_idea` & `the_loot`** — AI-generated rebuild pitches; conflicts with `falsify`'s goal of relying on current public market evidence rather than vendor/LLM ideas.
- [ ] **`/api/database-stats` `marketDistribution`** — currently all zeros (broken upstream).
