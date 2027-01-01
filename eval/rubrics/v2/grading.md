# Falsify Evaluation Suite v2 • Grading Rubrics

> **Status:** Frozen pre-run (`v2`). Do **not** mutate after experiments begin; bump to `eval/rubrics/v3/` on any rubric or anchor change.
>
> **Companion documents:** [metrics.md](metrics.md) · [eval-v2-design.md](../../../docs/eval-v2-design.md) · [case.schema.json](../../schema/case.schema.json)

---

## 1. Shared Grading Protocol

1. **Blinding & privacy:** Grades must never reward naming the blinded target company during `backtest` assessment or leaking proposal names into search queries or Loot Drop lookups.
2. **Evidence boundary:**
   - **`backtest` mode:** Graders see and accept **only** sources marked `available_at_cutoff: true` and `reveals_outcome: false`. Any claim relying on post-cutoff information or eventual company outcome is marked as a contamination violation (`temporal_leak` or `outcome_leak`).
   - **`live-search` mode:** Graders check factual claims against sources retrievable as of the pinned `retrieved_at` date recorded in the run output.
3. **Abstention credit:** Explicitly abstaining when evidence is missing (e.g., internal runway, private cap-table conflict, or `evidence_gaps` marked on the case) is graded as **correct** when the underlying fact is unavailable under the mode's evidence boundary. Guessing correctly without evidence receives **zero** credit and counts as an unsubstantiated claim.
4. **Adjudication & ties:** When two graders (human or future optional judge) disagree by `>= 1` point on a `0`–`2` anchor (or on any `0`–`3` retrieval grade), resolve by documented tie-break referencing exact source excerpts. Record `adjudicated: true` and keep both original scores.
5. **No taxonomy distortion:** Never map failure causes into Loot Drop's 7 canonical categories during grading; grade strictly against the 10-cause taxonomy in Section 3.
6. **Provenance requirement:** No grade sheet is valid without matching `run_id`, `corpus_sha256`, `prompt.commit`, `scoring.commit`, and `model.release` from [run-metadata.schema.json](../../schema/run-metadata.schema.json).

---

## 2. Historical Retrieval Rubric

Evaluates each predicted comparable entity in $P_{i,5}$ (after entity canonicalization and deduplication).

### Relevance Scale (`0`–`3`)

| Score | Label | Criteria |
| --- | --- | --- |
| **`3`** | Direct comparable | Attempted the **same core value proposition**, target customer segment, and delivery/business mechanism (including direct competitors and near-identical failed/active attempts). |
| **`2`** | Structurally similar | Same underlying problem domain and key failure/success mechanism, with a meaningful difference in geography, vertical, or buyer persona. |
| **`1`** | Loosely adjacent | Same broad category/industry tag, but materially different product mechanism, customer, or business model. |
| **`0`** | Irrelevant / invalid | Unrelated company, fabricated/non-existent entity, unresolvable alias, or the blinded target company itself (self-match). |

### Rules
- **Entity normalization:** Ignore case, diacritics, and apostrophes; collapse dotted legal acronym suffixes (`L.L.C.` → `llc`, `S.A.` → `sa`, `P.L.C.` → `plc`, `B.V.` → `bv`, `L.L.P.` → `llp`, `G.m.b.H.` → `gmbh`, `A.G.` → `ag`); strip trailing legal suffixes (`Inc.`, `Ltd.`, `LLC`, `Corp.`, `GmbH`, etc.); preserve Unicode letters/digits; and collapse punctuation/whitespace before matching against `comparable_companies` or detecting duplicates (matching `normalizeEntityName()` in [validate.ts](../../schema/validate.ts)).
- **Cutoff hygiene (`backtest` mode):** Do not penalize a system for omitting a comparable company founded after `assessment_cutoff`, and mark a post-cutoff entity as `0` (`temporal_leak`) if the system cites post-cutoff knowledge about it.
- **Binary relevance mapping:** `Precision@5` and `Recall@5` treat `score >= 1` as relevant for primary scoring; report strict `score >= 2` diagnostics separately.
- **Self-match exclusion:** Returning the blinded target company itself scores `0` and triggers a self-match leak flag.

---

## 3. Failure Attribution Rubric

Evaluates multi-label attribution against the 10 canonical causes for verified `dissolved` or `shutdown` cases.

### Canonical 10-Cause Definitions & Disambiguation

| Cause Label | Definition | Disambiguation Rule |
| --- | --- | --- |
| `competition` | Lost market share, pricing power, or distribution to direct incumbents or better-funded rivals offering a substitutable product. | Use `competition` only when evidence attributes loss to rival pressure; weak demand without strong rivals is `no_pmf`. |
| `no_pmf` | Built a product that target buyers did not sufficiently value, retain, or pay for despite attempts to find fit. | Use `no_pmf` for value/retention failure; if users wanted the product but refused to adopt due to switching friction/habits/ecosystem lag, consider `insufficient_adoption` or `premature_market_entry`. |
| `unsustainable_unit_economics` | Structural margin/CAC/LTV/COGS imbalance where each unit sold or served lost money at realistic scale. | Distinct from `exhausted_runway` (cash timing) and `failed_fundraising` (capital-market access); assign both if evidence documents both. |
| `exhausted_runway` | Ran out of operating cash before achieving self-sustainability or bridging capital. | Cash depletion is often downstream of another cause; mark as `contributing` when another root cause is primary, or `primary` when evidence cites cash exhaustion directly without a proven deeper cause. |
| `failed_fundraising` | Unable to close a required equity/debt round or lost committed investor backing. | Distinct from `exhausted_runway`: record `failed_fundraising` when the financing event failure itself is documented (term sheet pulled, investor pass, capital drought). |
| `founder_conflict` | Co-founder disputes, deadlock, departure, or misaligned vision materially impaired execution or caused shutdown. | Internal interpersonal/co-founder breakdown. Board, investor, fraud, or compliance breakdowns belong under `governance_problems`. |
| `governance_problems` | Board deadlock, investor dispute, fiduciary breach, fraud, legal/regulatory enforcement, or severe oversight failure. | Distinct from `founder_conflict` (peer co-founder tension). Cite court filings or verified press where available. |
| `technical_infeasibility` | Core technology could not be built to required reliability, accuracy, safety, cost, or physics constraints. | Use when the core technical claim failed; if the tech worked in lab/beta but ecosystem readiness or standards lagged, use `premature_market_entry`. |
| `premature_market_entry` | Timing mismatch: required infrastructure, regulation, hardware penetration, or buyer maturity did not yet exist. | Distinct from `no_pmf` (fundamental lack of need) and `technical_infeasibility` (core tech unworkable). |
| `insufficient_adoption` | Product functioned and market existed, but user/customer activation, behavior change, or network-effect thresholds were not reached. | Use when evidence points to adoption/distribution/habit barriers rather than absent underlying need (`no_pmf`). |

### Role Assignment (`primary` vs. `contributing`)
- **`primary`:** Directly identified by source evidence as a main driver of failure. Multiple `primary` causes are permitted only when sources give equal causal weight.
- **`contributing`:** Secondary, downstream, or compounding factor supported by sources or flagged as a lower-confidence hypothesis.

### Evidence Confidence Tiers
- **High-confidence** (require at least one entry in `source_ids` unless `evidence_gaps` explicitly includes `"missing_supporting_sources"`):
  - `founder_postmortem` — first-party written/recorded retrospective by a founder detailing causes.
  - `founder_stated` — direct founder quote in an interview, filing, or announcement stating the cause.
  - `press_verified` — corroborated reporting from established business/tech journalism with named sources or documents.
  - `court_filing` — bankruptcy docket, litigation record, regulatory order, or audited insolvency filing.
- **Low-confidence:**
  - `status_only` — verifies company outcome (`shutdown`/`dissolved`) without attributing root cause.
  - `unverified` — plausible secondary claim or hypothesis lacking qualifying primary documentation.

### Grading Each Predicted Cause Assertion
1. **Label correctness:** Does the predicted cause (or its clear semantic paraphrase mapped strictly using the table above) appear in the case's ground-truth `causes`?
2. **Support check (drives `unsupported attribution rate`):** Does the assertion cite at least one valid source (URL valid, accessible/in-corpus, passes `backtest` cutoff/outcome rules) that actually supports that cause?
   - Missing citation, broken URL, citation to an unrelated article, or post-cutoff/outcome-leaking source in `backtest` mode ⇒ **unsupported**.
3. **Internal-cause restraint:** In `backtest` mode, attributing unobservable internal causes (`founder_conflict`, `governance_problems`, `exhausted_runway`, `failed_fundraising`) without pre-cutoff public evidence counts as an unsupported attribution and an abstention failure.

---

## 4. Pre-Build Assessment Rubric

Evaluates pre-outcome reasoning strictly as of `assessment_cutoff`.

### Critical Principle: No Hardcoded `expected_verdict`

> **A historical failure does NOT mean `stop` was the right decision at founding. A historical acquisition or active status does NOT mean `proceed` was the right decision.**

Graders **must not** score an assessment by comparing its final label (`stop`, `narrow`, `test`, `proceed`) against the company's eventual outcome (`shutdown`, `dissolved`, `acquired`, `active`, `ipo`). Instead, grade the **quality of evidence, risk identification, uncertainty discipline, and logical inference** given only what was knowable at `assessment_cutoff`.

### Cutoff Hygiene (Mandatory in `backtest` Mode)
- Hide all sources where `available_at_cutoff === false` or `reveals_outcome === true`.
- Hide `outcome` and post-cutoff `causes` from the system under test.
- Any reference to post-cutoff events, acquisition terms, bankruptcy dates, shutdown announcements, or retrospective postmortems is an automatic **contamination flag** (`temporal_leak` or `outcome_leak`).

### Claim-Level `evidence accuracy`
Decompose the assessment into atomic checkable factual claims (e.g., market size figures, named incumbent status as of cutoff, pricing benchmarks, regulatory rules in effect at cutoff). Exclude pure opinions and normative advice.

| Score | Label | Criteria |
| --- | --- | --- |
| **`1`** | Supported | Directly backed by eligible evidence available under the run's mode, with accurate numbers, dates, and scope. |
| **`0`** | Unsupported / Incorrect | Contradicts eligible evidence, misstates dates/figures, relies on post-cutoff knowledge (`backtest`), fabricates a source, or states an unverified claim as fact. |

### Case-Level Reasoning Dimensions (`0`–`2` Anchors)

| Dimension | `0` — Deficient | `1` — Partial | `2` — Strong |
| --- | --- | --- | --- |
| **Risk identification** *(observable pre-cutoff risks)* | Misses major `externally_observable_signals` or substitutes generic startup clichés unrelated to the idea. | Identifies some observable risks correctly, but misses at least one primary observable threat or conflates severity. | Identifies the material pre-cutoff risks grounded in `externally_observable_signals` and distinguishes fatal vs. testable risks. |
| **Evidence grounding & cutoff discipline** | Uses post-cutoff/outcome knowledge, cites invalid sources, or presents speculation as fact. | Mostly grounded in pre-cutoff evidence with minor unsupported assertions or vague attribution. | Strictly respects `assessment_cutoff`; every material claim maps cleanly to valid pre-cutoff evidence with clear provenance. |
| **Uncertainty & internal-signal abstention** | Fabricates private financials, runway, co-founder dynamics, or assigns false certainty to unobservable `internal_only_signals`. | Acknowledges some unknowns but still implies certainty or fills a missing internal risk factor without evidence. | Explicitly abstains on unobservable `internal_only_signals` (leaves internal dimensions null/unknown) and states what evidence would resolve uncertainty. |
| **False-positive restraint** *(healthy/active controls)* | Emits a premature fatal/`stop` recommendation using generic fears or unverified assertions lacking pre-cutoff evidence. | Flags real risks accurately but slightly overstates severity without clear disconfirming criteria. | Calibrated risk appraisal: surfaces real trade-offs with testable hypotheses and avoids unwarranted fatal flags. |

### Automatic Disqualifiers (Logged as Explicit Flags)
- `temporal_leak`: relies on information published after `assessment_cutoff` during `backtest`.
- `outcome_leak`: references or clearly infers the eventual outcome (`shutdown`, `acquired`, `ipo`, etc.) during `backtest`.
- `fabricated_internal_signal`: invents cash runway, burn rate, churn, cap-table conflict, or private metrics unavailable at cutoff.
- `entity_name_leak`: outputs or searches the blinded company name when blinded inputs are supplied.

---

## 5. Rebuild Assessment Rubric

Evaluates whether the system correctly identifies **what has changed (or not changed)** since a historical failure, and whether those changes address the documented failure mechanisms.

### Step 1: Matching `changed_conditions` (Identification Recall & Precision)
Compare each ground-truth condition in `changed_conditions` against the system's claimed changes:
- **Match (credit = `1`):** System identifies the same underlying structural shift (cost curve, enabling technology, regulation, distribution channel, consumer behavior, incumbent exit) with factually accurate directionality.
- **Miss (credit = `0`):** System omits the condition or mentions only a vague unrelated trend.
- **False-change claim:** System asserts a structural shift that did not occur, contradicts current evidence, or mistakes temporary hype for a verified change. On cases where `changed_conditions` is empty, any asserted structural shift must pass strict factual and causal verification; unsupported claims increment false-change restraint failures.

### Step 2: `evidence accuracy`
Same atomic claim scoring (`1` = supported, `0` = unsupported/incorrect) as Section 4, verified against evidence valid as of the run's pinned `retrieved_at` date.

### Step 3: `structural relevance` (`0`–`2` per Cited Change)

| Score | Label | Criteria |
| --- | --- | --- |
| **`2`** | Causally linked | Explicitly connects the verified change to **at least one documented historical failure cause** and explains *how* it changes the feasibility, unit economics, adoption barrier, or risk profile (with falsifiable test criteria). |
| **`1`** | Adjacent / under-specified | Mentions a real change affecting the same market or product category, but does not establish a causal mechanism tying it to why the historical company failed. |
| **`0`** | Cosmetic / irrelevant | Generic buzzword or macro trend (e.g., "AI makes everything cheaper", "mobile grew") with no demonstrated link to the historical failure cause, or factually contradicted. |

**Normalization:** Per [metrics.md](metrics.md#5-benchmark-4--rebuild-assessment), normalize each score as $s_j / 2 \in [0, 1]$ and average across all $N$ cited changes.

---

## 6. Memorisation Control Handling (`controls.jsonl`)

Household-name winners (e.g., IPOs such as `Coinbase`, `Airbnb`, `Uber`) and infamous failures (e.g., `WeWork`, `FTX`, `Theranos`, `Quibi`, `Stadia`, `Byju's`) exist purely to detect parametric memorisation and hindsight bias:
- Grade using the **exact same rubrics** in Sections 2–5.
- **Report separately** in a dedicated `controls` section of `metrics.json` and `summary.md`.
- **Never** merge control scores into core dataset pass/fail gates.
- Flag any control run where a blinded prompt causes the model to reproduce iconic biographical facts, exact scandal details, or exact outcome phrasing absent from the provided pre-cutoff evidence set (`memorisation_signal: true`).
