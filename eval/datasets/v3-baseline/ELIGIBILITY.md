# `eval/datasets/v3-baseline/` — Eligibility Audit & Small-Sample Caveat

> **Status:** Initial verified baseline cohort (PR-2). **Not** the full 110-case target corpus.
> `eval/datasets/v2/` remains completely immutable.

## Summary Counts

| Split | Verified Eligible | Candidate Pool | Target (Design Spec) | Role |
| --- | ---: | ---: | ---: | --- |
| `dev.jsonl` | **6** | 7 (`F08, F09, F12, F18, C01, C03, C04`) | 54 | Run in PR-3 (`E0` vs. `E3`) |
| `held_out.jsonl` | **4** | 4 (`F15, F23, C02, C05`) | 36 | **Strictly frozen — do NOT run or tune in PR-3** |
| `controls.jsonl` | **2** | 4 starter candidates (`Airbnb`, `Coinbase`, `WeWork`, `Theranos`) | 20 | Isolated memorisation controls (reported separately) |
| **Total** | **12** | **33** | **110** | Initial baseline establishment |

**Small-sample caveat:** `n_dev = 6` (`3` verified-cause shutdowns, `3` active controls) is **6.7%** of the 90-case core design target (`54` dev + `36` held-out), and `n_controls = 2` is **10%** of the 20-case memorisation control target (winner-only starter set — no verified household-name failure control included yet). PR-3 establishes an initial directional baseline and surfaces instrumentation/workflow weaknesses; it **cannot** support statistically powered claims, empirical weight fitting (`E7`), or ranking changes (`E5`/`E6`).

## Every Case Decision (`eval/datasets/v2/` → `v3-baseline/`)

### Included in `dev.jsonl` (`6 / 7` candidates)

| Case | Company | Outcome | Cutoff | Frozen Pre-Cutoff Sources | Outcome / Cause Source | Notes & `v2` Refinements |
| --- | --- | --- | --- | --- | --- | --- |
| `F08` | Oico | `shutdown` | `2022-01-27` | `F08_s1` (InfoMoney `2021-03-16`), `F08_s2` (Bloomberg Línea `2022-01-27`), `F08_s3` (Startups.com.br `2022-01-27`) | `F08_s4` (Startups.com.br `2023-05-16`) | Direct quote from co-founder Pedro Rocha; `v2` `exhausted_runway` tightened to `failed_fundraising` because Oico paused with remaining cash to preserve resources during VC tightening. |
| `F09` | Neverland | `shutdown` | `2021-04-25` | `F09_s1` (TechCrunch `2021-04-25`) | `F09_s2` (TechCrunch `2023-04-27`) | Confidence tightened from `founder_stated` to `press_verified`: "dwindling unit economics" is TechCrunch narration in `F09_s2`, while co-founder Vera Kutsenko's direct quote addresses timing. |
| `F18` | Airware | `shutdown` | `2016-03-31` | `F18_s1` (TechCrunch `2013-05-15`), `F18_s2` (TechCrunch `2016-03-31`) | `F18_s3` (TechCrunch `2018-09-14`) | Cause confidence tightened from `founder_stated` to `press_verified` (ex-employee/press reporting in TechCrunch). `premature_market_entry` replaces unquoted `no_pmf`. |
| `C01` | Plausible Analytics | `active` | `2021-01-28` | `C01_s1` (`2020-06-18`), `C01_s2` (`2021-01-28`) | `C01_s3` (`2022-06-22`) | Bootstrapped open-source analytics control. |
| `C03` | Stillwhite | `active` | `2016-06-22` | `C03_s1` (Mamamia `2016-06-22`) | `C03_s2` (Business Insider `2019-07-13`), `C03_s3` (stillwhite.com/press, undated) | Bootstrapped wedding dress marketplace control. |
| `C04` | Buttondown | `active` | `2023-11-28` | `C04_s1` (`2023-11-28`) | `C04_s2` (`2024-12-28`), `C04_s3` (`2025-12-25`) | Bootstrapped developer newsletter SaaS control. |

### Excluded from `dev.jsonl` (`1 / 7` candidates)

| Case | Company | Reason Excluded |
| --- | --- | --- |
| `F12` | Fetchr | Post-cutoff founder postmortem (`calvinc.substack.com/p/fetchr-thesis-on-ai-x-shopping`, `2025-08-05`) is verified, **but** no clean pre-cutoff non-outcome primary/press source describing Fetchr's AI personal-shopper concept passed verification: `techcrunch.com/2024/04/04/...` had 0 mentions of Fetchr, `voguebusiness.com/...` returned 404, `apps.apple.com/...` returned 404, `extruct.ai` conflated a 2015 Fetchr entity, and `calvinc.substack.com/p/suffering-growth` (`2024-06-24`) discussed earlier failed pivots rather than the AI personal-shopper concept. Excluded honestly rather than forcing inclusion. |

### Included in `held_out.jsonl` (`4 / 4` candidates — Strictly Frozen)

| Case | Company | Outcome | Cutoff | Frozen Pre-Cutoff Sources | Outcome / Cause Source | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `F15` | Balanced | `shutdown` | `2013-04-02` | `F15_s1` (TechCrunch `2012-11-16`), `F15_s2` (TechCrunch `2013-04-02`) | `F15_s3` (TechCrunch `2015-03-13`) | `competition` `founder_stated`; `unsustainable_unit_economics` downgraded to `unverified` (not explicitly supported by `F15_s3`). |
| `F23` | TAXA Biotechnologies | `shutdown` | `2013-05-17` | `F23_s1` (Make: `2013-05-17`) | `F23_s2` (Business Insider `2017-08-27`), `F23_s3` (USDA APHIS PDF, undated) | `F23_s2` paywalled past intro; `technical_infeasibility` `press_verified`, `exhausted_runway` downgraded to `unverified`. |
| `C02` | Tally | `active` | `2025-02-24` | `C02_s1` (`2025-02-24`) | `C02_s2` (`2026-09-22`) | Bootstrapped form builder control. |
| `C05` | Polar | `active` | `2025-06-17` | `C05_s1` (`2025-06-17`) | `C05_s2` (`2026-05-20`), `C05_s3` (`2026-10-08`) | Open-source developer MoR control. |

### Excluded from Both Splits (`18 / 29` legacy `v2` cases)

- **Acquired (non-failure, `2`):** `F06` (Elucify, `dev`), `F14` (Fello, `held_out`) — not failure shutdowns; lack distressed/successful acquisition evidence.
- **Disputed outcome (`1`):** `F24` (CrowdMed, `held_out`) — unconfirmed 2024 acquisition claim vs. Oct 2023 offline status.
- **Status-only shutdowns (`15`):** `dev`: `F01, F02, F04, F10, F13, F16, F19, F20, F22`; `held_out`: `F03, F05, F07, F11, F17, F21` — no verified primary failure cause (`F20` notes insolvency filing without verified postmortem/docket). Deferred to post-baseline `eval/datasets/v3/` expansion.

### Memorisation Controls (`controls.jsonl`: `2` included, `2` deferred)

- **Included:** `M01` (Airbnb, `ipo`, cutoff `2011-07-25`, TechCrunch Series B `2011-07-25`), `M02` (Coinbase, `ipo`, cutoff `2013-12-12`, YC Blog Series B `2013-12-12`).
- **Deferred (not forced):**
  - `WeWork` — filed Chapter 11 (Nov 2023) and emerged restructured (Jun 2024); ambiguous outcome category under the 5-outcome enum (`active` vs. `dissolved`).
  - `Theranos` — SEC fraud press release (`2018-03-14`) verified HTTP 200, but 2014 pre-cutoff press URLs (`medcitynews`, `businessinsider`) returned 403/404 during automated verification. Add during post-baseline expansion once a non-paywalled pre-cutoff snapshot is archived.

## Note on Frozen Evidence (`evidence/*.json`)

Every `available_at_cutoff: true` source across all 12 records has a corresponding verbatim excerpt file in `eval/datasets/v3-baseline/evidence/<source_id>.json` fetched directly from the live canonical URL on `2027-01-01` (no nav chrome, no paywall stubs, no fabricated text). All 17 files are hashed into `manifest.json` under `evidence_snapshot_sha256`.
