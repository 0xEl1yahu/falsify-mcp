import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  CategoryBundle,
  CategoryStats,
  PrebuildAnswers,
  ResearchInput,
  SearchSpec,
} from '../../src/domain/types.ts'
import type { PrebuildRiskResult } from '../../src/domain/prebuild-scoring.ts'
import { PREBUILD_DIMENSIONS } from '../../src/domain/types.ts'
import type { SiteJsonDeps } from '../../src/loot-drop/site-json.ts'
import { validateJsonlFile } from '../schema/validate.ts'
import type { EvalCase } from '../schema/validate.ts'
import { verifyManifest } from '../scorers/manifest.ts'

const DEFAULT_BASELINE_TAG = 'baseline-v0.8'
const EXPECTED_BASELINE_SHA = '0f128ff3f58c6b1c43480d97b0ee42f7481b2c71'
const DEFAULT_RUN_ID = '2027-01-01-baseline-v0.8-vs-hardened-v0.8'
const LOOT_DROP_ORIGIN = 'https://www.loot-drop.io'

interface LoadedEngine {
  plan: (input: ResearchInput) => SearchSpec
  research: (
    input: ResearchInput,
    read: (category: string) => Promise<CategoryBundle>,
  ) => Promise<Record<string, unknown>>
  assess: (
    input: { category?: string; answers: PrebuildAnswers; unitCost?: number },
    read: (category: string) => Promise<CategoryBundle>,
  ) => Promise<Record<string, unknown>>
  prebuildRiskIndex: (answers: PrebuildAnswers, stats: CategoryStats | null) => PrebuildRiskResult
  readCategoryBundle: (category: string, deps?: SiteJsonDeps) => Promise<CategoryBundle>
  clearSiteJsonCache: () => void
  parseStats: (text: string, url: string) => CategoryStats
  clearCategoryCache: () => void
  sanitizeWarnings: (warnings: string[]) => string[]
}

interface PromptFixture {
  prompt_id: string
  category: string
  idea: string
  terms?: string[]
}

interface ExploreCountsFixture {
  fetchedAt?: string
  counts: Record<string, number>
}

interface FixturePack {
  articlesJson: Record<string, unknown>
  databaseStatsJson: Record<string, unknown>
  exploreCounts: Record<string, number>
  promptsById: Map<string, PromptFixture>
}

interface CaseStageSnapshot {
  plan: {
    ok: boolean
    error: string | null
    name: string | null
    category: string | null
    queries: string[]
  }
  bundle: {
    ok: boolean
    error: string | null
    statsSource: string | null
    failures: number | null
    smallSampleWarning: boolean | null
    freshnessGap: number | null
    globalCanonicalTotal: number | null
    enrichmentWarningCount: number
    hasPlaybook: boolean
    relatedTypeCount: number
  }
  research: {
    ok: boolean
    error: string | null
    status: string | null
    category: string | null
    topPriorityDimension: string | null
    warningCount: number
    enrichmentWarningCount: number
  }
  assessFull: {
    ok: boolean
    error: string | null
    status: string | null
    category: string | null
    coveragePercent: number | null
    weightedScore: number | null
    reportedExternalPercentTotal: number | null
    excludedInternalWeightPercent: number | null
    internalReadinessCompliant: boolean
    requiredPriceIsNegZero: boolean
  }
  assessPartial: {
    ok: boolean
    error: string | null
    status: string | null
    category: string | null
    coveragePercent: number | null
    weightedScore: number | null
    unweightedScore: number | null
    internalReadinessCompliant: boolean
  }
}

interface CaseComparisonRow {
  caseId: string
  legacyId: string
  split: 'dev' | 'held_out'
  category: string
  identicalAcrossAllChecks: boolean
  differences: string[]
  baseline: CaseStageSnapshot
  hardened: CaseStageSnapshot
}

interface ProbeOutcome {
  id: string
  area: string
  description: string
  baselinePassed: boolean
  hardenedPassed: boolean
  baselineDetail: string
  hardenedDetail: string
  status: 'improved' | 'regressed' | 'both_pass' | 'both_fail'
}

interface SplitSummary {
  caseCount: number
  planIdentical: number
  bundleIdentical: number
  researchIdentical: number
  assessFullIdentical: number
  assessPartialIdentical: number
  allChecksIdentical: number
  casesWithDifferences: number
  deltas: {
    statusFieldAddedOnAssessFull: number
    categoryTrimChangedOnAssessFull: number
    reportedExternalPercentTotalChanged: number
    requiredPriceNegZeroFixed: number
    enrichmentWarningsChanged: number
  }
}

export interface CompareBaselineOptions {
  repoRoot?: string
  datasetDir?: string
  fixturesDir?: string
  baselineRef?: string
  outputDir?: string
  ranAt?: string
}

export interface CompareBaselineReport {
  metadata: Record<string, unknown>
  metrics: {
    splits: {
      dev: SplitSummary
      held_out: SplitSummary
    }
    probes: {
      total: number
      baselinePassed: number
      hardenedPassed: number
      improved: number
      regressed: number
      bothPass: number
      bothFail: number
    }
  }
  results: {
    dev: CaseComparisonRow[]
    held_out: CaseComparisonRow[]
    probes: ProbeOutcome[]
  }
  summaryMarkdown: string
}

const SYNTHETIC_FULL_ANSWERS: PrebuildAnswers = {
  'Market Crowding & Differentiation': { level: 2, evidence: 'Synthetic eval fixture' },
  'Buyer Pain & Switching Urgency': { level: 1, evidence: 'Synthetic eval fixture' },
  'Structural Unit Economics': { level: 1, evidence: 'Synthetic eval fixture' },
  'Technical & Distribution Feasibility': { level: 0, evidence: 'Synthetic eval fixture' },
  'Legal & Regulatory Exposure': { level: 1, evidence: 'Synthetic eval fixture' },
}

const SYNTHETIC_PARTIAL_ANSWERS: PrebuildAnswers = {
  'Market Crowding & Differentiation': { level: 2, evidence: 'Synthetic eval fixture' },
  'Buyer Pain & Switching Urgency': { level: 1, evidence: 'Synthetic eval fixture' },
  'Structural Unit Economics': { level: 0, evidence: 'Synthetic eval fixture' },
}

function runGit(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  })
}

function loadFixtures(fixturesDir: string): FixturePack {
  const articlesJson = JSON.parse(
    readFileSync(join(fixturesDir, 'ld_articles.json'), 'utf8'),
  ) as Record<string, unknown>
  const databaseStatsJson = JSON.parse(
    readFileSync(join(fixturesDir, 'ld_database_stats.json'), 'utf8'),
  ) as Record<string, unknown>
  const exploreRaw = JSON.parse(
    readFileSync(join(fixturesDir, 'ld_explore_counts.json'), 'utf8'),
  ) as ExploreCountsFixture
  const promptsRaw = JSON.parse(
    readFileSync(join(fixturesDir, 'prompts.json'), 'utf8'),
  ) as PromptFixture[]

  const promptsById = new Map<string, PromptFixture>()
  for (const prompt of promptsRaw) {
    promptsById.set(prompt.prompt_id, prompt)
  }

  return {
    articlesJson,
    databaseStatsJson,
    exploreCounts: exploreRaw.counts ?? {},
    promptsById,
  }
}

function createFixtureFetcher(
  fixtures: FixturePack,
  overrides?: {
    articlesPayload?: unknown
    articlesStatus?: number
    databaseStatsPayload?: unknown
    exploreCounts?: Record<string, number>
    htmlBody?: string
    onExploreUrl?: (url: string) => void
  },
): typeof fetch {
  return async (input: string | URL | Request) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const parsed = new URL(rawUrl)
    if (parsed.origin !== LOOT_DROP_ORIGIN) {
      throw new Error(`Offline stub blocked unexpected origin: ${parsed.origin}`)
    }
    if (parsed.pathname === '/data/product-type-articles.json') {
      const status = overrides?.articlesStatus ?? 200
      if (status !== 200) {
        return jsonResponse({ error: 'simulated upstream failure' }, status)
      }
      return jsonResponse(overrides?.articlesPayload ?? fixtures.articlesJson, 200)
    }
    if (parsed.pathname === '/api/database-stats') {
      return jsonResponse(overrides?.databaseStatsPayload ?? fixtures.databaseStatsJson, 200)
    }
    if (parsed.pathname === '/api/database-explore') {
      overrides?.onExploreUrl?.(rawUrl)
      const productType = parsed.searchParams.get('productType') ?? ''
      const counts = overrides?.exploreCounts ?? fixtures.exploreCounts
      const exact = Object.hasOwn(counts, productType) ? counts[productType] : undefined
      const lowerMatch = Object.entries(counts).find(
        ([k]) => k.toLowerCase() === productType.toLowerCase(),
      )?.[1]
      const total = exact ?? lowerMatch ?? 0
      return jsonResponse({ total }, 200)
    }
    if (parsed.pathname.startsWith('/deep-dive/')) {
      return htmlResponse(
        overrides?.htmlBody ??
          '<html><body><p>100 failures</p><p>Competition 50%</p><p>No Market Need 50%</p></body></html>',
        200,
      )
    }
    return jsonResponse({ error: 'unmocked offline path' }, 404)
  }
}

async function loadEngineFromRoot(rootDir: string): Promise<LoadedEngine> {
  const researchMod = (await import(
    pathToFileURL(join(rootDir, 'src/domain/research.ts')).href
  )) as Pick<LoadedEngine, 'plan' | 'research' | 'assess'>
  const scoringMod = (await import(
    pathToFileURL(join(rootDir, 'src/domain/prebuild-scoring.ts')).href
  )) as Pick<LoadedEngine, 'prebuildRiskIndex'>
  const siteJsonMod = (await import(
    pathToFileURL(join(rootDir, 'src/loot-drop/site-json.ts')).href
  )) as Pick<LoadedEngine, 'readCategoryBundle' | 'clearSiteJsonCache'>
  const siteMod = (await import(
    pathToFileURL(join(rootDir, 'src/loot-drop/site.ts')).href
  )) as Pick<LoadedEngine, 'parseStats' | 'clearCategoryCache'>
  const contractMod = (await import(
    pathToFileURL(join(rootDir, 'src/rest/contract.ts')).href
  )) as Pick<LoadedEngine, 'sanitizeWarnings'>

  return {
    plan: researchMod.plan,
    research: researchMod.research,
    assess: researchMod.assess,
    prebuildRiskIndex: scoringMod.prebuildRiskIndex,
    readCategoryBundle: siteJsonMod.readCategoryBundle,
    clearSiteJsonCache: siteJsonMod.clearSiteJsonCache,
    parseStats: siteMod.parseStats,
    clearCategoryCache: siteMod.clearCategoryCache,
    sanitizeWarnings: contractMod.sanitizeWarnings,
  }
}

function isInternalReadinessCompliant(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 2) return false
  return value.every(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as { status?: unknown }).status === 'unassessed_internal' &&
      (entry as { level?: unknown }).level === null,
  )
}

function getWeightedField(output: Record<string, unknown>, field: string): number | string | null {
  const risk = output.risk as { weighted?: Record<string, unknown> | null } | undefined
  const val = risk?.weighted?.[field]
  return typeof val === 'number' || typeof val === 'string' ? val : null
}

async function runCaseSnapshot(
  engine: LoadedEngine,
  evalCase: EvalCase,
  prompt: PromptFixture,
  fetcher: typeof fetch,
): Promise<CaseStageSnapshot> {
  engine.clearSiteJsonCache()
  engine.clearCategoryCache()

  const readBundle = (category: string) =>
    engine.readCategoryBundle(category, { fetcher, useCache: false })

  let planSnap: CaseStageSnapshot['plan']
  try {
    const spec = engine.plan({
      idea: evalCase.idea_blinded,
      category: evalCase.category,
      terms: prompt.terms,
    })
    planSnap = {
      ok: true,
      error: null,
      name: spec.name,
      category: spec.category,
      queries: spec.queries,
    }
  } catch (err) {
    planSnap = {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      name: null,
      category: null,
      queries: [],
    }
  }

  let bundleSnap: CaseStageSnapshot['bundle']
  try {
    const bundle = await readBundle(evalCase.category)
    bundleSnap = {
      ok: true,
      error: null,
      statsSource: bundle.statsSource,
      failures: bundle.stats.failures,
      smallSampleWarning: bundle.smallSampleWarning,
      freshnessGap: bundle.freshnessGap,
      globalCanonicalTotal: bundle.globalCanonicalTotal,
      enrichmentWarningCount: bundle.enrichmentWarnings.length,
      hasPlaybook: bundle.playbook !== null,
      relatedTypeCount: bundle.relatedTypes.length,
    }
  } catch (err) {
    bundleSnap = {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      statsSource: null,
      failures: null,
      smallSampleWarning: null,
      freshnessGap: null,
      globalCanonicalTotal: null,
      enrichmentWarningCount: 0,
      hasPlaybook: false,
      relatedTypeCount: 0,
    }
  }

  let researchSnap: CaseStageSnapshot['research']
  try {
    const res = await engine.research(
      {
        idea: evalCase.idea_blinded,
        category: evalCase.category,
        terms: prompt.terms,
      },
      readBundle,
    )
    const priorities = Array.isArray(res.priorities)
      ? (res.priorities as Array<{ dimension?: string }>)
      : []
    const warnings = Array.isArray(res.warnings) ? res.warnings : []
    const enrichmentWarnings = Array.isArray(res.enrichmentWarnings) ? res.enrichmentWarnings : []
    researchSnap = {
      ok: true,
      error: null,
      status: typeof res.status === 'string' ? res.status : null,
      category: typeof res.category === 'string' ? res.category : null,
      topPriorityDimension: priorities[0]?.dimension ?? null,
      warningCount: warnings.length,
      enrichmentWarningCount: enrichmentWarnings.length,
    }
  } catch (err) {
    researchSnap = {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      status: null,
      category: null,
      topPriorityDimension: null,
      warningCount: 0,
      enrichmentWarningCount: 0,
    }
  }

  let assessFullSnap: CaseStageSnapshot['assessFull']
  try {
    const res = await engine.assess(
      {
        category: `  ${evalCase.category}  `,
        answers: SYNTHETIC_FULL_ANSWERS,
        unitCost: -0,
      },
      readBundle,
    )
    const reqPrice = res.requiredPriceFor20PercentGrossMarginAfter25PercentCostReduction
    assessFullSnap = {
      ok: true,
      error: null,
      status: typeof res.status === 'string' ? res.status : null,
      category: typeof res.category === 'string' ? res.category : null,
      coveragePercent: getWeightedField(res, 'coveragePercent') as number | null,
      weightedScore: getWeightedField(res, 'score') as number | null,
      reportedExternalPercentTotal: getWeightedField(res, 'reportedExternalPercentTotal') as
        number | null,
      excludedInternalWeightPercent: getWeightedField(res, 'excludedInternalWeightPercent') as
        number | null,
      internalReadinessCompliant: isInternalReadinessCompliant(res.internalReadiness),
      requiredPriceIsNegZero: Object.is(reqPrice, -0),
    }
  } catch (err) {
    assessFullSnap = {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      status: null,
      category: null,
      coveragePercent: null,
      weightedScore: null,
      reportedExternalPercentTotal: null,
      excludedInternalWeightPercent: null,
      internalReadinessCompliant: false,
      requiredPriceIsNegZero: false,
    }
  }

  let assessPartialSnap: CaseStageSnapshot['assessPartial']
  try {
    const res = await engine.assess(
      {
        category: evalCase.category,
        answers: SYNTHETIC_PARTIAL_ANSWERS,
      },
      readBundle,
    )
    const risk = res.risk as { unweightedScore?: number | null } | undefined
    assessPartialSnap = {
      ok: true,
      error: null,
      status: typeof res.status === 'string' ? res.status : null,
      category: typeof res.category === 'string' ? res.category : null,
      coveragePercent: getWeightedField(res, 'coveragePercent') as number | null,
      weightedScore: getWeightedField(res, 'score') as number | null,
      unweightedScore: typeof risk?.unweightedScore === 'number' ? risk.unweightedScore : null,
      internalReadinessCompliant: isInternalReadinessCompliant(res.internalReadiness),
    }
  } catch (err) {
    assessPartialSnap = {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      status: null,
      category: null,
      coveragePercent: null,
      weightedScore: null,
      unweightedScore: null,
      internalReadinessCompliant: false,
    }
  }

  return {
    plan: planSnap,
    bundle: bundleSnap,
    research: researchSnap,
    assessFull: assessFullSnap,
    assessPartial: assessPartialSnap,
  }
}

function diffSnapshots(baseline: CaseStageSnapshot, hardened: CaseStageSnapshot): string[] {
  const diffs: string[] = []
  if (JSON.stringify(baseline.plan) !== JSON.stringify(hardened.plan)) diffs.push('plan')
  if (JSON.stringify(baseline.bundle) !== JSON.stringify(hardened.bundle)) diffs.push('bundle')
  if (JSON.stringify(baseline.research) !== JSON.stringify(hardened.research)) {
    diffs.push('research')
  }
  if (JSON.stringify(baseline.assessFull) !== JSON.stringify(hardened.assessFull)) {
    diffs.push('assess_full')
  }
  if (JSON.stringify(baseline.assessPartial) !== JSON.stringify(hardened.assessPartial)) {
    diffs.push('assess_partial')
  }
  return diffs
}

function summarizeSplit(rows: CaseComparisonRow[]): SplitSummary {
  const summary: SplitSummary = {
    caseCount: rows.length,
    planIdentical: 0,
    bundleIdentical: 0,
    researchIdentical: 0,
    assessFullIdentical: 0,
    assessPartialIdentical: 0,
    allChecksIdentical: 0,
    casesWithDifferences: 0,
    deltas: {
      statusFieldAddedOnAssessFull: 0,
      categoryTrimChangedOnAssessFull: 0,
      reportedExternalPercentTotalChanged: 0,
      requiredPriceNegZeroFixed: 0,
      enrichmentWarningsChanged: 0,
    },
  }

  for (const row of rows) {
    const diffSet = new Set(row.differences)
    if (!diffSet.has('plan')) summary.planIdentical += 1
    if (!diffSet.has('bundle')) summary.bundleIdentical += 1
    if (!diffSet.has('research')) summary.researchIdentical += 1
    if (!diffSet.has('assess_full')) summary.assessFullIdentical += 1
    if (!diffSet.has('assess_partial')) summary.assessPartialIdentical += 1
    if (row.identicalAcrossAllChecks) summary.allChecksIdentical += 1
    else summary.casesWithDifferences += 1

    if (row.baseline.assessFull.status === null && row.hardened.assessFull.status !== null) {
      summary.deltas.statusFieldAddedOnAssessFull += 1
    }
    if (row.baseline.assessFull.category !== row.hardened.assessFull.category) {
      summary.deltas.categoryTrimChangedOnAssessFull += 1
    }
    if (
      row.baseline.assessFull.reportedExternalPercentTotal !==
      row.hardened.assessFull.reportedExternalPercentTotal
    ) {
      summary.deltas.reportedExternalPercentTotalChanged += 1
    }
    if (
      row.baseline.assessFull.requiredPriceIsNegZero &&
      !row.hardened.assessFull.requiredPriceIsNegZero
    ) {
      summary.deltas.requiredPriceNegZeroFixed += 1
    }
    if (row.baseline.bundle.enrichmentWarningCount !== row.hardened.bundle.enrichmentWarningCount) {
      summary.deltas.enrichmentWarningsChanged += 1
    }
  }

  return summary
}

function makeProbeStatus(baselinePassed: boolean, hardenedPassed: boolean): ProbeOutcome['status'] {
  if (!baselinePassed && hardenedPassed) return 'improved'
  if (baselinePassed && !hardenedPassed) return 'regressed'
  if (baselinePassed && hardenedPassed) return 'both_pass'
  return 'both_fail'
}

async function runHardeningProbes(
  baseline: LoadedEngine,
  hardened: LoadedEngine,
  fixtures: FixturePack,
): Promise<ProbeOutcome[]> {
  const probes: ProbeOutcome[] = []

  const pushProbe = (
    id: string,
    area: string,
    description: string,
    b: { passed: boolean; detail: string },
    h: { passed: boolean; detail: string },
  ) => {
    probes.push({
      id,
      area,
      description,
      baselinePassed: b.passed,
      hardenedPassed: h.passed,
      baselineDetail: b.detail,
      hardenedDetail: h.detail,
      status: makeProbeStatus(b.passed, h.passed),
    })
  }

  // Probe 1: common opener false positive
  const p1 = (engine: LoadedEngine) => {
    try {
      const spec = engine.plan({ idea: 'It is a productivity app', category: 'Productivity' })
      return {
        passed: spec.name === '' && spec.category === 'Productivity',
        detail: `name='${spec.name}', category='${String(spec.category)}'`,
      }
    } catch (err) {
      return { passed: false, detail: `threw: ${err instanceof Error ? err.message : String(err)}` }
    }
  }
  pushProbe(
    'P01_plan_common_opener',
    'plan',
    "plan({ idea: 'It is a productivity app', category: 'Productivity' }) does not capture 'It' as proposalName",
    p1(baseline),
    p1(hardened),
  )

  // Probe 2: punctuation-only proposalName
  const p2 = (engine: LoadedEngine) => {
    try {
      const spec = engine.plan({
        idea: 'Track metrics',
        proposalName: '---',
        category: 'SaaS (B2B)',
      })
      return {
        passed: spec.queries.includes('track') && spec.category === 'SaaS (B2B)',
        detail: `queries=${JSON.stringify(spec.queries)}, category='${String(spec.category)}'`,
      }
    } catch (err) {
      return { passed: false, detail: `threw: ${err instanceof Error ? err.message : String(err)}` }
    }
  }
  pushProbe(
    'P02_plan_punctuation_proposal_name',
    'plan',
    "plan({ idea: 'Track metrics', proposalName: '---', category: 'SaaS (B2B)' }) ignores empty normalized name",
    p2(baseline),
    p2(hardened),
  )

  // Probe 3: short proposalName word-boundary stripping
  const p3 = (engine: LoadedEngine) => {
    try {
      const spec = engine.plan({
        idea: 'Go helps teams search google',
        category: 'Developer Tools',
      })
      return {
        passed: spec.queries.includes('google') && !spec.queries.includes('go'),
        detail: `name='${spec.name}', queries=${JSON.stringify(spec.queries)}`,
      }
    } catch (err) {
      return { passed: false, detail: `threw: ${err instanceof Error ? err.message : String(err)}` }
    }
  }
  pushProbe(
    'P03_plan_short_name_word_boundary',
    'plan',
    "plan({ idea: 'Go helps teams search google', category: 'Developer Tools' }) keeps 'google' intact",
    p3(baseline),
    p3(hardened),
  )

  // Probe 4: punctuation-only idea rejects cleanly
  const p4 = (engine: LoadedEngine) => {
    try {
      const spec = engine.plan({ idea: '   ---   ' })
      return { passed: false, detail: `did not throw; queries=${JSON.stringify(spec.queries)}` }
    } catch (err) {
      return { passed: true, detail: `threw: ${err instanceof Error ? err.message : String(err)}` }
    }
  }
  pushProbe(
    'P04_plan_punctuation_only_idea',
    'plan',
    "plan({ idea: '   ---   ' }) rejects empty normalized idea instead of returning queries: []",
    p4(baseline),
    p4(hardened),
  )

  // Probe 5: HTML fallback isolation (must use injected deps.fetcher, not globalThis.fetch)
  const p5 = async (engine: LoadedEngine) => {
    engine.clearSiteJsonCache()
    engine.clearCategoryCache()
    const origFetch = globalThis.fetch
    let globalCalls = 0
    let injectedHtmlCalls = 0
    const cannedHtml =
      '<html><body><p>100 failures</p><p>Competition 50%</p><p>No Market Need 50%</p></body></html>'

    globalThis.fetch = async () => {
      globalCalls += 1
      return htmlResponse(cannedHtml, 200)
    }

    const injectedFetcher: typeof fetch = async (input) => {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(rawUrl)
      if (parsed.pathname === '/data/product-type-articles.json') {
        return jsonResponse({ error: 'down' }, 503)
      }
      if (parsed.pathname.startsWith('/deep-dive/')) {
        injectedHtmlCalls += 1
        return htmlResponse(cannedHtml, 200)
      }
      return jsonResponse({ total: 0 }, 200)
    }

    try {
      const bundle = await engine.readCategoryBundle('Developer Tools', {
        fetcher: injectedFetcher,
        useCache: false,
      })
      const passed = globalCalls === 0 && injectedHtmlCalls === 1 && bundle.statsSource === 'html'
      return {
        passed,
        detail: `globalCalls=${globalCalls}, injectedHtmlCalls=${injectedHtmlCalls}, statsSource=${bundle.statsSource}`,
      }
    } catch (err) {
      return {
        passed: false,
        detail: `threw (globalCalls=${globalCalls}): ${err instanceof Error ? err.message : String(err)}`,
      }
    } finally {
      globalThis.fetch = origFetch
    }
  }
  pushProbe(
    'P05_bundle_html_fallback_isolation',
    'site-json',
    'readCategoryBundle() HTML fallback uses injected deps.fetcher instead of global fetch when useCache: false',
    await p5(baseline),
    await p5(hardened),
  )

  // Probe 6: avgLifespan: {}, empty topCauses, negative freshnessGap, slug explore dedup
  const p6 = async (engine: LoadedEngine) => {
    engine.clearSiteJsonCache()
    engine.clearCategoryCache()
    const exploreUrls: string[] = []
    const syntheticArticles = {
      generatedAt: '2027-01-01',
      articles: {
        'developer-tools': {
          meta: {
            name: 'Developer Tools',
            count: 100,
            avgLifespan: {},
            totalBurnedFormatted: '$1B',
            codBreakdown: [
              { cause: 'Competition', percentage: 60 },
              { cause: 'No Market Need', percentage: 40 },
            ],
          },
        },
      },
    }
    const fetcher = createFixtureFetcher(fixtures, {
      articlesPayload: syntheticArticles,
      databaseStatsPayload: { topCauses: [] },
      exploreCounts: { 'Developer Tools': 80 },
      onExploreUrl: (u) => exploreUrls.push(u),
    })
    const bundle = await engine.readCategoryBundle('developer-tools', { fetcher, useCache: false })
    const avgOk = bundle.stats.averageYears === null
    const emptyTopCausesWarn = bundle.enrichmentWarnings.some((w) =>
      w.toLowerCase().includes('topcauses'),
    )
    const negGapWarn =
      bundle.freshnessGap === -20 &&
      bundle.enrichmentWarnings.some((w) => w.toLowerCase().includes('lower than snapshot'))
    const dedupOk = exploreUrls.length === 1
    return {
      passed: avgOk && emptyTopCausesWarn && negGapWarn && dedupOk,
      detail: `avgLifespan=${JSON.stringify(bundle.stats.averageYears)}, emptyTopCausesWarn=${emptyTopCausesWarn}, negGapWarn=${negGapWarn}, exploreCalls=${exploreUrls.length}`,
    }
  }
  pushProbe(
    'P06_bundle_dirty_fields_and_slug_dedup',
    'site-json',
    'readCategoryBundle() rejects avgLifespan:{}, warns on empty topCauses & negative freshnessGap, and avoids duplicate explore call on slug input',
    await p6(baseline),
    await p6(hardened),
  )

  // Probe 7: parseStats regex edge cases
  const p7 = (engine: LoadedEngine) => {
    const url = 'https://www.loot-drop.io/deep-dive/test'
    let decimalRejected = false
    try {
      engine.parseStats('10.5 failures\nCompetition 50%\nNo Market Need 50%', url)
    } catch {
      decimalRejected = true
    }
    let negativeFailureRejected = false
    try {
      engine.parseStats('-10 failures\nCompetition 50%\nNo Market Need 50%', url)
    } catch {
      negativeFailureRejected = true
    }
    let negativePctCaptured: boolean
    try {
      const s = engine.parseStats('10 failures\nCompetition -5%\nNo Market Need 105%', url)
      negativePctCaptured = s.sharesPercent.Competition === -5
    } catch {
      negativePctCaptured = false
    }
    let badCapOrYearsNull: boolean
    try {
      const s = engine.parseStats(
        '10 failures\n$. capital burned\n. yr avg lifespan\nCompetition 50%\nNo Market Need 50%',
        url,
      )
      badCapOrYearsNull = s.capital === null && s.averageYears === null
    } catch {
      badCapOrYearsNull = false
    }
    const passed =
      decimalRejected && negativeFailureRejected && negativePctCaptured && badCapOrYearsNull
    return {
      passed,
      detail: `decimalRejected=${decimalRejected}, negFailRejected=${negativeFailureRejected}, negPctCaptured=${negativePctCaptured}, badCapYearsNull=${badCapOrYearsNull}`,
    }
  }
  pushProbe(
    'P07_parse_stats_boundaries',
    'site',
    "parseStats() rejects '10.5 failures' & '-10 failures', captures '-5%' so distributionError catches it, and rejects '$.' / '.'",
    p7(baseline),
    p7(hardened),
  )

  // Probe 8: prebuildRiskIndex rounding mismatch (coveragePercent: 100 while score: null)
  const p8 = (engine: LoadedEngine) => {
    const stats: CategoryStats = {
      url: 'https://www.loot-drop.io/deep-dive/test',
      failures: 100,
      sharesPercent: {
        Competition: 0.001,
        'No Market Need': 99.999,
      },
      capital: null,
      averageYears: null,
    }
    const answers: PrebuildAnswers = {
      'Buyer Pain & Switching Urgency': { level: 1, evidence: 'Synthetic' },
    }
    const res = engine.prebuildRiskIndex(answers, stats)
    const cov = res.weighted?.coveragePercent ?? null
    const score = res.weighted?.score ?? null
    const passed = cov !== null && cov < 100 && score === null
    return {
      passed,
      detail: `coveragePercent=${String(cov)}, score=${String(score)}`,
    }
  }
  pushProbe(
    'P08_prebuild_coverage_vs_score_invariant',
    'prebuild-scoring',
    'prebuildRiskIndex() caps coveragePercent below 100 when score is null (tiny unanswered weight 0.001)',
    p8(baseline),
    p8(hardened),
  )

  // Probe 9: assess() unitCost: -0, trimmed category, status presence
  const p9 = async (engine: LoadedEngine) => {
    const bundleReader = async (category: string): Promise<CategoryBundle> => ({
      stats: {
        url: 'https://www.loot-drop.io/deep-dive/' + category.toLowerCase().replace(/\s+/g, '-'),
        failures: 100,
        sharesPercent: { Competition: 60, 'No Market Need': 40 },
        capital: '$1B',
        averageYears: '3.2',
      },
      statsSource: 'json',
      staticSnapshotDate: '2027-01-01',
      liveCount: 100,
      freshnessGap: 0,
      smallSampleWarning: false,
      globalCanonicalTotal: 100,
      globalBaseline: null,
      playbook: null,
      relatedTypes: [],
      enrichmentWarnings: [],
    })
    const res = await engine.assess(
      {
        category: '  Developer Tools  ',
        answers: SYNTHETIC_FULL_ANSWERS,
        unitCost: -0,
      },
      bundleReader,
    )
    const reqPrice = res.requiredPriceFor20PercentGrossMarginAfter25PercentCostReduction
    const noNegZero = Object.is(reqPrice, 0)
    const trimmed = res.category === 'Developer Tools'
    const hasStatus = res.status === 'ok'
    return {
      passed: noNegZero && trimmed && hasStatus,
      detail: `isPosZero=${noNegZero}, category=${JSON.stringify(res.category)}, status=${JSON.stringify(res.status)}`,
    }
  }
  pushProbe(
    'P09_assess_negzero_trim_status',
    'research',
    "assess() normalizes unitCost -0 -> +0, trims category, and includes status: 'ok'",
    await p9(baseline),
    await p9(hardened),
  )

  // Probe 10: sanitizeWarnings() dead branch & size-limit misclassification
  const p10 = (engine: LoadedEngine) => {
    const out = engine.sanitizeWarnings([
      'Failure shares sum to 110.0% (expected 100%)',
      'HTTP response exceeded size limit',
    ])
    const distMsg = out[0] ?? ''
    const sizeMsg = out[1] ?? ''
    const distOk = distMsg.toLowerCase().includes('distribution')
    const sizeOk = sizeMsg.toLowerCase().includes('size limit')
    return {
      passed: distOk && sizeOk,
      detail: `dist='${distMsg}' | size='${sizeMsg}'`,
    }
  }
  pushProbe(
    'P10_sanitize_warnings_accuracy',
    'rest-contract',
    "sanitizeWarnings() classifies '%' distribution errors and 'exceeded size limit' accurately",
    p10(baseline),
    p10(hardened),
  )

  return probes
}

function renderSummaryMarkdown(report: {
  metadata: Record<string, unknown>
  metrics: CompareBaselineReport['metrics']
  results: CompareBaselineReport['results']
}): string {
  const { metadata, metrics, results } = report
  const dev = metrics.splits.dev
  const heldOut = metrics.splits.held_out
  const baselineSha = String(metadata.baseline_sha)
  const hardenedSha = String(metadata.hardened_sha)
  const corpusSha = String(metadata.corpus_sha256)

  const lines: string[] = [
    '# Baseline Comparison: Original `v0.8` vs. Hardened `v0.8`',
    '',
    `- **Baseline ref:** \`${String(metadata.baseline_tag)}\` (\`${baselineSha}\`)`,
    `- **Hardened ref:** \`${String(metadata.hardened_ref)}\` (\`${hardenedSha}\`)`,
    `- **Corpus SHA-256:** \`${corpusSha}\``,
    `- **Mode:** \`${String(metadata.mode)}\` (100% offline deterministic fixtures from \`experiments/data/\`)`,
    `- **Ran at:** \`${String(metadata.ran_at)}\``,
    '',
    '> **Governance:** `dev` (17 cases) and `held_out` (12 cases) are reported separately. Never tune prompts, weights, or code against `held_out.jsonl`.',
    '',
    '## Frozen Corpus Comparison (`dev` vs. `held_out`)',
    '',
    '| Metric | `dev` (17) | `held_out` (12) |',
    '| --- | ---: | ---: |',
    `| Cases evaluated | ${dev.caseCount} | ${heldOut.caseCount} |`,
    `| \`plan()\` identical | ${dev.planIdentical}/${dev.caseCount} | ${heldOut.planIdentical}/${heldOut.caseCount} |`,
    `| \`readCategoryBundle()\` identical | ${dev.bundleIdentical}/${dev.caseCount} | ${heldOut.bundleIdentical}/${heldOut.caseCount} |`,
    `| \`research()\` identical | ${dev.researchIdentical}/${dev.caseCount} | ${heldOut.researchIdentical}/${heldOut.caseCount} |`,
    `| \`assess()\` (full 5-dim + \`-0\` + untrimmed cat) identical | ${dev.assessFullIdentical}/${dev.caseCount} | ${heldOut.assessFullIdentical}/${heldOut.caseCount} |`,
    `| \`assess()\` (partial 3-dim) identical | ${dev.assessPartialIdentical}/${dev.caseCount} | ${heldOut.assessPartialIdentical}/${heldOut.caseCount} |`,
    `| Cases with intentional hardening diffs | ${dev.casesWithDifferences}/${dev.caseCount} | ${heldOut.casesWithDifferences}/${heldOut.caseCount} |`,
    `| \`status\` field added on \`assess()\` | ${dev.deltas.statusFieldAddedOnAssessFull} | ${heldOut.deltas.statusFieldAddedOnAssessFull} |`,
    `| Leading/trailing whitespace trimmed on \`assess().category\` | ${dev.deltas.categoryTrimChangedOnAssessFull} | ${heldOut.deltas.categoryTrimChangedOnAssessFull} |`,
    `| \`reportedExternalPercentTotal\` normalized by \`totalAll\` | ${dev.deltas.reportedExternalPercentTotalChanged} | ${heldOut.deltas.reportedExternalPercentTotalChanged} |`,
    `| \`requiredPrice(-0)\` fixed from \`-0\` to \`+0\` | ${dev.deltas.requiredPriceNegZeroFixed} | ${heldOut.deltas.requiredPriceNegZeroFixed} |`,
    `| \`enrichmentWarnings\` count changed | ${dev.deltas.enrichmentWarningsChanged} | ${heldOut.deltas.enrichmentWarningsChanged} |`,
    '',
    '### What Stayed Identical vs. What Intentionally Changed',
    '',
    '- **Stayed identical:** `plan()` queries/categories/names, `readCategoryBundle()` core `statsSource`, `failures`, `smallSampleWarning`, `freshnessGap`, `globalCanonicalTotal`, `playbook`, `relatedTypes`, and `research()` `topPriorityDimension` across both `dev` (17) and `held_out` (12).',
    '- **Intentionally changed:** `assess()` (both full 5-dim and partial 3-dim) now emits `status` (`"ok"`/`"partial"`), trims `category`, normalizes `reportedExternalPercentTotal` by `totalAll` (matching `excludedInternalWeightPercent`), and normalizes `requiredPrice(-0)` from `-0` to `+0`. `readCategoryBundle()` / `research()` emit an extra enrichment warning on `Hardware` (`freshnessGap: -1`) where the live count in `experiments/data/ld_explore_counts.json` is lower than the static snapshot count.',
    '',
    `## Edge-Case Hardening Probes (${metrics.probes.baselinePassed}/${metrics.probes.total} baseline → ${metrics.probes.hardenedPassed}/${metrics.probes.total} hardened)`,
    '',
    '| Probe | Area | Original `v0.8` | Hardened `v0.8` | Status |',
    '| --- | --- | :---: | :---: | --- |',
  ]

  for (const probe of results.probes) {
    const bCell = probe.baselinePassed ? 'PASS' : 'FAIL'
    const hCell = probe.hardenedPassed ? 'PASS' : 'FAIL'
    lines.push(
      `| \`${probe.id}\` | \`${probe.area}\` | ${bCell} | ${hCell} | \`${probe.status}\` |`,
    )
  }

  lines.push('')
  lines.push('### Probe Details')
  lines.push('')
  for (const probe of results.probes) {
    lines.push(`- **\`${probe.id}\`** — ${probe.description}`)
    lines.push(`  - Original \`v0.8\`: ${probe.baselineDetail}`)
    lines.push(`  - Hardened \`v0.8\`: ${probe.hardenedDetail}`)
  }
  lines.push('')

  return lines.join('\n')
}

export async function compareBaseline(
  options?: CompareBaselineOptions,
): Promise<CompareBaselineReport> {
  const repoRoot = resolve(options?.repoRoot ?? process.cwd())
  const datasetDir = resolve(options?.datasetDir ?? join(repoRoot, 'eval/datasets/v2'))
  const fixturesDir = resolve(options?.fixturesDir ?? join(repoRoot, 'experiments/data'))
  const baselineRef = options?.baselineRef ?? DEFAULT_BASELINE_TAG
  const outputDir = resolve(options?.outputDir ?? join(repoRoot, 'eval/runs', DEFAULT_RUN_ID))
  const ranAt = options?.ranAt ?? new Date().toISOString()

  const verification = verifyManifest(datasetDir)
  if (!verification.ok || !verification.corpus_sha256 || !verification.manifest) {
    throw new Error(
      `eval/datasets/v2 manifest verification failed:\n${verification.errors.map((e) => `  - ${e}`).join('\n')}`,
    )
  }

  const baselineSha = runGit(['rev-parse', baselineRef], repoRoot)
  const hardenedSha = runGit(['rev-parse', 'HEAD'], repoRoot)
  const fixtures = loadFixtures(fixturesDir)
  const fetcher = createFixtureFetcher(fixtures)

  const devCases = validateJsonlFile(join(datasetDir, 'dev.jsonl'))
  const heldOutCases = validateJsonlFile(join(datasetDir, 'held_out.jsonl'))

  const tempParent = mkdtempSync(join(tmpdir(), 'falsify-baseline-'))
  const worktreeDir = join(tempParent, 'wt')
  const wtNodeModules = join(worktreeDir, 'node_modules')
  let createdNodeModulesLink = false

  try {
    runGit(['worktree', 'add', '--detach', worktreeDir, baselineSha], repoRoot)
    const repoNodeModules = join(repoRoot, 'node_modules')
    if (!existsSync(wtNodeModules) && existsSync(repoNodeModules)) {
      symlinkSync(repoNodeModules, wtNodeModules)
      createdNodeModulesLink = true
    }

    const baselineEngine = await loadEngineFromRoot(worktreeDir)
    const hardenedEngine = await loadEngineFromRoot(repoRoot)

    const compareSplit = async (
      split: 'dev' | 'held_out',
      cases: EvalCase[],
    ): Promise<CaseComparisonRow[]> => {
      const rows: CaseComparisonRow[] = []
      for (const evalCase of cases) {
        const legacyId = evalCase.legacy_id ?? evalCase.id
        const prompt = fixtures.promptsById.get(legacyId)
        if (!prompt) {
          throw new Error(`Missing prompt fixture in prompts.json for legacy_id='${legacyId}'`)
        }
        const baselineSnap = await runCaseSnapshot(baselineEngine, evalCase, prompt, fetcher)
        const hardenedSnap = await runCaseSnapshot(hardenedEngine, evalCase, prompt, fetcher)
        const differences = diffSnapshots(baselineSnap, hardenedSnap)
        rows.push({
          caseId: evalCase.id,
          legacyId,
          split,
          category: evalCase.category,
          identicalAcrossAllChecks: differences.length === 0,
          differences,
          baseline: baselineSnap,
          hardened: hardenedSnap,
        })
      }
      return rows
    }

    const devRows = await compareSplit('dev', devCases)
    const heldOutRows = await compareSplit('held_out', heldOutCases)
    const probes = await runHardeningProbes(baselineEngine, hardenedEngine, fixtures)

    const probeMetrics = {
      total: probes.length,
      baselinePassed: probes.filter((p) => p.baselinePassed).length,
      hardenedPassed: probes.filter((p) => p.hardenedPassed).length,
      improved: probes.filter((p) => p.status === 'improved').length,
      regressed: probes.filter((p) => p.status === 'regressed').length,
      bothPass: probes.filter((p) => p.status === 'both_pass').length,
      bothFail: probes.filter((p) => p.status === 'both_fail').length,
    }

    const metadata: Record<string, unknown> = {
      run_id: DEFAULT_RUN_ID,
      mode: 'offline-deterministic-comparison',
      baseline_ref: baselineSha,
      baseline_tag: baselineRef,
      baseline_sha: baselineSha,
      baseline_expected_sha_match: baselineSha === EXPECTED_BASELINE_SHA,
      hardened_ref: 'HEAD',
      hardened_sha: hardenedSha,
      corpus_version: verification.manifest.version,
      corpus_sha256: verification.corpus_sha256,
      files: {
        dev: {
          path: 'eval/datasets/v2/dev.jsonl',
          sha256: verification.manifest.files.dev.sha256,
          count: verification.manifest.files.dev.count,
        },
        held_out: {
          path: 'eval/datasets/v2/held_out.jsonl',
          sha256: verification.manifest.files.held_out.sha256,
          count: verification.manifest.files.held_out.count,
        },
      },
      fixtures: [
        'experiments/data/ld_articles.json',
        'experiments/data/ld_database_stats.json',
        'experiments/data/ld_explore_counts.json',
        'experiments/data/prompts.json',
      ],
      dimensions_evaluated: [...PREBUILD_DIMENSIONS],
      ran_at: ranAt,
    }

    const metrics: CompareBaselineReport['metrics'] = {
      splits: {
        dev: summarizeSplit(devRows),
        held_out: summarizeSplit(heldOutRows),
      },
      probes: probeMetrics,
    }

    const results: CompareBaselineReport['results'] = {
      dev: devRows,
      held_out: heldOutRows,
      probes,
    }

    const summaryMarkdown = renderSummaryMarkdown({ metadata, metrics, results })

    mkdirSync(outputDir, { recursive: true })
    writeFileSync(join(outputDir, 'metadata.json'), `${JSON.stringify(metadata, null, 2)}\n`)
    writeFileSync(join(outputDir, 'metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`)
    writeFileSync(join(outputDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`)
    writeFileSync(join(outputDir, 'summary.md'), summaryMarkdown)

    return { metadata, metrics, results, summaryMarkdown }
  } finally {
    if (createdNodeModulesLink && existsSync(wtNodeModules)) {
      rmSync(wtNodeModules, { force: true })
    }
    try {
      runGit(['worktree', 'remove', '--force', worktreeDir], repoRoot)
    } catch {
      // Fall back to removing the temp directory and pruning stale worktree metadata.
      rmSync(tempParent, { recursive: true, force: true })
      try {
        runGit(['worktree', 'prune'], repoRoot)
      } catch {
        // Ignore prune failure during cleanup.
      }
    }
    rmSync(tempParent, { recursive: true, force: true })
  }
}

function resolveEntryPath(entry: string): string {
  const resolved = resolve(entry)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolveEntryPath(process.argv[1])).href
) {
  compareBaseline()
    .then((report) => {
      const { dev, held_out: heldOut } = report.metrics.splits
      const { probes } = report.metrics
      console.log(
        `OK: dev=${dev.caseCount} (${dev.allChecksIdentical} identical, ${dev.casesWithDifferences} changed), ` +
          `held_out=${heldOut.caseCount} (${heldOut.allChecksIdentical} identical, ${heldOut.casesWithDifferences} changed), ` +
          `probes=${probes.baselinePassed}/${probes.total} baseline -> ${probes.hardenedPassed}/${probes.total} hardened`,
      )
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err))
      process.exitCode = 1
    })
}
