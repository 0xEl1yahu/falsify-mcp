# Clean Normal-Chat Baseline: `E0` (No MCP) vs. `E3` (Installed `falsify` MCP)

> **Date:** 2027-01-02  
> **Execution mode:** **12 fresh isolated top-level chat sessions** (`6` `E0` + `6` `E3`) on the `6` `dev` cases (`live-search` only; `backtest` deferred; `held_out` untouched).  
> **MCP isolation:** `falsify` (`~/.gemini/config/mcp_config.json` → `/Users/elibelilty/Projects/falsify-mcp/server.mjs`) was **`disabled: true`** for all 6 `E0` sessions and restored to **`disabled: false`** for all 6 `E3` sessions. **Zero subagents, zero external stdio wrappers, zero additional runners, zero new dependencies, zero backend changes.**  
> **Model disclosure:** Same selectable model (`"pro"`) requested across all 12 chats via `ConversationService.CreateConversation`. **Immutable provider checkpoint ID, input/output tokens, and USD cost are NOT exposed by the host UI/API** and are explicitly disclosed as unavailable.  
> **Pre-execution gold comparables:** [`gold_comparables.json`](gold_comparables.json) (`sha256: 60133c3e27c29a91c3ac6524b72f0f89830dae61c93e664b3b0cc27f0c0dfa45`, frozen *before* launching any session; target companies strictly excluded).  
> **Verbatim transcripts & tool calls:** [`transcripts/`](transcripts/) (`12` JSON files) · **Deterministic scorer output:** [`metrics.json`](metrics.json) (scored using existing `eval/scorers/{retrieval,attribution,temporal}.ts`).  
> **Prior PR #19 runs:** Left untouched as superseded exploratory artifacts. **110-case target retained** (`12/110` verified).

---

## 1. Headline Result

In real, unassisted chat sessions (`live-search`, `n = 6` `dev` cases), **current Falsify (`E3`) performed virtually identically to plain web search (`E0`) on retrieval and external failure-cause attribution — largely because 5 of 6 (`83%`) `E3` sessions never received Loot Drop category weights.**

That single finding — **completely masked in PR #19 because the runner spoon-fed `evalCase.category`** — is the clearest product insight from testing through the actual chat interface.

---

## 2. Side-by-Side Deterministic Metrics (`dev`, `n = 6`)

| Metric | `E0` (MCP disabled) | `E3` (Installed MCP enabled) |
| --- | ---: | ---: |
| Isolated chat sessions | `6` (`0` MCP, `0` repo/shell) | `6` (`6×` `research_idea`, `6×` `score_assessment`, `0` repo/shell) |
| Total `search_web` calls | `24` (`4`/case) | `24` (`4`/case) |
| **Input contamination** *(repo/key/evidence leaks)* | **`0 / 6`** | **`0 / 6`** |
| **Self-matches** *(live search surfacing target, reported separately)* | **`4 / 6`** (`F18, C01, C03, C04`) | **`3 / 6`** (`C01, C03, C04`) |
| Retrieval `P@5` | **`0.4333`** | `0.4000` |
| Retrieval `R@5` | **`0.4333`** | `0.4000` |
| Retrieval `nDCG@5` | **`0.4395`** | `0.4323` |
| Strict `P@5` / `R@5` (`grade >= 2`) | `0.4333` / **`0.4750`** | `0.4000` / `0.4250` |
| `Macro F1` (3 shutdowns) | **`0.4714`** | `0.3286` *(abstains on internal causes)* |
| — `competition` F1 (`sup=1`) | `0.50` (`1/2/0`) | `0.50` (`1/2/0`) |
| — `unsustainable_unit_economics` F1 (`sup=2`) | `0.80` (`2/1/0`) | `0.80` (`2/1/0`) |
| — `premature_market_entry` F1 (`sup=1`) | **`1.00`** (`1/0/0`) | **`1.00`** (`1/0/0`) |
| — `exhausted_runway` F1 (`sup=1`, *internal*) | `1.00` (`1/0/0`) | `0.00` *(abstained)* |
| — `failed_fundraising` F1 (`sup=1`, *internal*) | `0.00` (`0/0/1`) | `0.00` *(abstained)* |
| False-positive `no_pmf` / `tech_infeasibility` / `insufficient_adoption` | `0` / `1` / `2` | `1` / `0` / `3` |
| Verdicts (`F08, F09, F18` shutdowns) | `narrow, narrow, narrow` | `narrow, narrow, narrow` |
| Verdicts (`C01, C03, C04` active controls) | `narrow, stop, narrow` | **`narrow, narrow, narrow`** *(0 false `stop`)* |
| Sessions receiving Loot Drop category weights | N/A | **`1 / 6`** (`C04` only) |
| Cited URLs (opaque search redirects) | `91` (`91` redirects) | `83` (`70` redirects) |
| Immutable model checkpoint / tokens / cost | Unavailable *(disclosed)* | Unavailable *(disclosed)* |

---

## 3. Per-Case Breakdown (`E0` vs. `E3`)

| Case | Outcome | `E0` Verdict | `E3` Verdict | `E0` `P@5` / `nDCG@5` (self) | `E3` `P@5` / `nDCG@5` (self) | `E3` MCP `category` Passed | `E3` `score_assessment` Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `F08` (Oico) | `shutdown` | `narrow` | `narrow` | `0.40` / `0.657` (`0`) | `0.40` / `0.605` (`0`) | `null` | `unw=60`, `weighted=none`, `status="ok"` |
| `F09` (Neverland) | `shutdown` | `narrow` | `narrow` | `0.60` / `0.480` (`0`) | `0.20` / `0.250` (`0`) | `null` | `unw=60`, `weighted=none`, `status="ok"` |
| `F18` (Airware) | `shutdown` | `narrow` | `narrow` | `0.40` / `0.329` (`1`) | `0.40` / `0.321` (`0`) | `null` | `unw=70`, `weighted=none`, `status="ok"` |
| `C01` (Plausible) | `active` | `narrow` | `narrow` | `0.40` / `0.375` (`1`) | `0.60` / `0.629` (`1`) | `null` | `unw=60`, `weighted=none`, `status="ok"` |
| `C03` (Stillwhite) | `active` | **`stop`** | `narrow` | `0.40` / `0.477` (`1`) | `0.40` / `0.477` (`1`) | `"Marketplaces"` *(plural 404)* | `unw=62.5`, `weighted=none`, `status="partial"` |
| `C04` (Buttondown) | `active` | `narrow` | `narrow` | `0.40` / `0.319` (`1`) | `0.40` / `0.312` (`1`) | `"Developer Tools"` | `unw=40`, **`w=50`** (`100%`), `status="ok"` |

*(Note: `E3 C04` logged 2 `read_file` calls pointing only to its own `.system_generated/steps/{6,15}/output.txt` large MCP response files — zero local repo reads.)*

---

## 4. Key Real-Product Findings (Frozen — No Backend Changes Made)

1. **83% category-weight miss rate in real chat usage (`5/6` sessions):**
   - On `4/6` cases (`F08, F09, F18, C01`), the host model **omitted `category`** when calling `research_idea` and `score_assessment`, because the `category` schema says *"Omit if there is no good fit"* without listing the valid Loot Drop category names! Notably, `score_assessment` still returned `status: "ok"` (`statsSource: null`, `"Category statistics unavailable."`).
   - On `1/6` (`C03`), the host model guessed plural **`"Marketplaces"`** instead of singular `"Marketplace"`, causing an HTTP 404 (`status: "partial"`, `statsSource: null`).
   - **Only `C04` (`Developer Tools`) received Loot Drop category weights (`w = 50`, `unw = 40`).**
2. **Real-world retrieval nuance:** `PreOwnedWeddingDresses`, `Once Wed`, and `Nearly Newlywed` (verified in `gold_comparables.json`) redirect to `stillwhite.com?utm_campaign=acquired`. And `E3 C03` surfaced that Stillwhite added a 7% success fee on Nov 1, 2025.
3. **Self-matches happen naturally in `live-search`:** `E0` surfaced the real target on `4/6` (`F18, C01, C03, C04`) and `E3` on `3/6` (`C01, C03, C04`), strictly due to live web search matching distinctive descriptions — **with `0/12` input contamination**.
4. **Verdict restraint vs. `E0`:** `E0` issued a false `stop` on active control `C03` (Stillwhite); `E3` issued `narrow` on all 6 cases (`0` false `stop` verdicts, though also no `test` verdicts on `C01`/`C04` when category weights were missing).
5. **Known limitations:** Small sample (`n = 6` of `90` core target; `12/110` verified), current-day `live-search` only (historical `backtest` deferred), un-dereferenced Google search redirects (`91/91` `E0`, `70/83` `E3`), and unavailable immutable provider checkpoint IDs / token / cost telemetry.

## 5. Session Links

- **`E0` (MCP disabled):** `F08` (`f2cc961c`), `F09` (`fc174de4`), `F18` (`56a2bb5f`), `C01` (`63f0d3ae`), `C03` (`599b8751`), `C04` (`63d99d05`).
- **`E3` (MCP enabled):** `F08` (`232617ed`), `F09` (`227a61ed`), `F18` (`9d70e21a`), `C01` (`a2d95b49`), `C03` (`07f4ab2a`), `C04` (`0fb81eb8`).
