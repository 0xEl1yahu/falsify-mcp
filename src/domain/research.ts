import { performance } from 'node:perf_hooks'
import {
  SMALL_SAMPLE_THRESHOLD,
  categoryUrl,
  parseStats,
  errorMessage,
  origin,
} from '../loot-drop/site.ts'
import { readCategoryBundle } from '../loot-drop/site-json.ts'
import { opportunityPoints, distributionError, requiredPrice } from './scoring.ts'
import {
  prebuildFramework,
  prebuildRiskIndex,
  internalReadinessSummary,
} from './prebuild-scoring.ts'
import {
  createSpanId,
  createTraceId,
  emitSpan,
  getTraceContext,
  isTelemetryEnabled,
  runWithTraceContext,
} from './telemetry.ts'
import type { SpanAttrs, TelemetryStatus } from './telemetry.ts'
import type {
  CategoryBundle,
  CategoryBundleReader,
  CategoryInput,
  CategoryReader,
  CategoryStats,
  GlobalBaseline,
  InferredOpportunity,
  Playbook,
  PrebuildAnswers,
  RelatedType,
  ResearchInput,
  SearchSpec,
} from './types.ts'
import { PREBUILD_DIMENSIONS, PREBUILD_TO_CAUSE } from './types.ts'

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []

function isCategoryBundle(value: CategoryBundle | CategoryStats): value is CategoryBundle {
  return 'stats' in value
}

const NON_PROPOSAL_OPENERS = new Set([
  'it',
  'this',
  'that',
  'there',
  'here',
  'we',
  'our',
  'my',
  'an',
  'a',
  'the',
  'software',
  'product',
  'platform',
  'app',
  'tool',
  'startup',
  'company',
  'service',
  'system',
  'solution',
  'productivity',
  'security',
  'fitness',
  'analytics',
  'automation',
  'developer',
  'enterprise',
  'business',
  'market',
  'marketplace',
  'finance',
  'fintech',
  'hardware',
  'health',
  'healthcare',
  'medical',
  'education',
  'cloud',
  'data',
  'ai',
  'api',
  'saas',
  'b2b',
  'b2c',
  'apps',
  'tools',
  'startups',
  'founders',
  'customers',
  'users',
  'mobile',
  'web',
])

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function wordBoundaryPattern(name: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, 'giu')
}

export function containsProposalName(text: string, name: string): boolean {
  const target = norm(name)
  if (!target) return false
  const trimmed = name.trim()
  if (target.length <= 3) {
    if (
      new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(trimmed)}(?![\\p{L}\\p{N}])`, 'iu').test(text)
    ) {
      return true
    }
    const nameWords = words(trimmed)
    if (
      nameWords.length > 1 &&
      new RegExp(
        `(?<![\\p{L}\\p{N}])${nameWords.map(escapeRegExp).join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`,
        'iu',
      ).test(text)
    ) {
      return true
    }
    return words(text).some((w) => norm(w) === target)
  }
  return norm(text).includes(target)
}

export function plan({ idea, proposalName, terms = [], category }: ResearchInput): SearchSpec {
  const telemetry = isTelemetryEnabled()
  const start = telemetry ? performance.now() : 0
  const rawImplicit = idea.match(
    /^([A-Z][\w.-]*)\s+(?:is|helps|coordinates|orchestrates|provides|manages|builds|automates|lets|runs|schedules)\b/,
  )?.[1]
  const implicit =
    rawImplicit && !NON_PROPOSAL_OPENERS.has(rawImplicit.toLowerCase()) ? rawImplicit : undefined
  const implicitNameDetected = !proposalName && Boolean(implicit)
  const name = (proposalName || implicit || '').trim()
  const normName = norm(name)
  const description = normName ? idea.replace(wordBoundaryPattern(name), ' ') : idea
  const queries = terms.slice()
  if (!queries.length) {
    const stop = new Set(
      'this that with from want build platform helps company make using would tool idea product startup project have will about'.split(
        ' ',
      ),
    )
    queries.push(...words(description).filter((w) => w.length > 3 && !stop.has(w)))
  }
  const rawTermCount = queries.length
  let droppedEmpty = 0
  let droppedNameLeak = 0
  let droppedSpecialChar = 0
  let droppedDuplicate = 0
  const seen = new Set<string>()
  const deduped: string[] = []
  for (const raw of queries) {
    const q = raw.trim().toLowerCase()
    if (!norm(q)) {
      droppedEmpty += 1
      continue
    }
    if (normName && containsProposalName(q, name)) {
      droppedNameLeak += 1
      continue
    }
    if (/[:/@]/.test(q)) {
      droppedSpecialChar += 1
      continue
    }
    if (seen.has(q)) {
      droppedDuplicate += 1
      continue
    }
    seen.add(q)
    deduped.push(q)
  }
  const clean = deduped.slice(0, 4)
  const droppedOverLimit = Math.max(0, deduped.length - clean.length)
  const droppedTerms =
    droppedEmpty + droppedNameLeak + droppedSpecialChar + droppedDuplicate + droppedOverLimit

  const emitPlan = (status: 'ok' | 'error', error?: { name: string; code: string }) => {
    if (!telemetry) return
    emitSpan({
      durationMs: performance.now() - start,
      interface: getTraceContext()?.interface ?? 'rest',
      op: 'domain.plan',
      status,
      attrs: {
        rawTermCount,
        finalQueryCount: clean.length,
        droppedTerms,
        droppedNameLeak,
        droppedSpecialChar,
        droppedDuplicate,
        droppedOverLimit,
        implicitNameDetected,
      },
      error,
    })
  }

  try {
    if (!clean.length && !words(description).length)
      throw Error('Describe the proposal or supply functional terms.')
    // Never send the proposal name in a category path either.
    if (category && normName && containsProposalName(category, name))
      throw Error('Supply a generic Loot Drop product category.')
    emitPlan('ok')
    return { name, queries: clean, category: category?.trim() || null }
  } catch (err) {
    const msg = errorMessage(err)
    const code =
      msg === 'Supply a generic Loot Drop product category.'
        ? 'category_privacy_error'
        : msg === 'Describe the proposal or supply functional terms.'
          ? 'invalid_input'
          : 'domain_error'
    emitPlan('error', { name: 'Error', code })
    throw err
  }
}

interface GuidanceResult {
  stats: CategoryStats | null
  categoryUrl: string | null
  statsSource: 'json' | 'html' | 'host-excerpt' | 'direct' | null
  staticSnapshotDate: string | null
  liveCount: number | null
  freshnessGap: number | null
  smallSampleWarning: boolean
  globalCanonicalTotal: number | null
  globalBaseline: GlobalBaseline | null
  playbook: Playbook | null
  relatedTypes: RelatedType[]
  warnings: string[]
  enrichmentWarnings: string[]
}

const emptyEnrichments = {
  staticSnapshotDate: null,
  liveCount: null,
  freshnessGap: null,
  globalCanonicalTotal: null,
  globalBaseline: null,
  playbook: null,
  relatedTypes: [] as RelatedType[],
  enrichmentWarnings: [] as string[],
}

async function guidance(
  { category, categoryEvidence }: CategoryInput,
  read: CategoryBundleReader | CategoryReader,
): Promise<GuidanceResult> {
  if (!category) {
    if (categoryEvidence) throw Error('Supply the matching category for the excerpt.')
    return {
      stats: null,
      categoryUrl: null,
      statsSource: null,
      smallSampleWarning: false,
      warnings: [],
      ...emptyEnrichments,
    }
  }
  const url = categoryUrl(category)
  if (categoryEvidence && categoryEvidence.url !== url)
    throw Error('The excerpt URL must match ' + url)
  try {
    if (categoryEvidence) {
      const stats = parseStats(categoryEvidence.excerpt, url)
      const issue = distributionError(stats)
      if (issue) throw Error(issue)
      return {
        stats,
        categoryUrl: url,
        statsSource: 'host-excerpt',
        smallSampleWarning: stats.failures < SMALL_SAMPLE_THRESHOLD,
        warnings: [],
        ...emptyEnrichments,
      }
    }
    const raw = await read(category)
    if (isCategoryBundle(raw)) {
      const issue = distributionError(raw.stats)
      if (issue) throw Error(issue)
      return {
        stats: raw.stats,
        categoryUrl: url,
        statsSource: raw.statsSource,
        staticSnapshotDate: raw.staticSnapshotDate,
        liveCount: raw.liveCount,
        freshnessGap: raw.freshnessGap,
        smallSampleWarning: raw.smallSampleWarning,
        globalCanonicalTotal: raw.globalCanonicalTotal,
        globalBaseline: raw.globalBaseline,
        playbook: raw.playbook,
        relatedTypes: raw.relatedTypes,
        warnings: [],
        enrichmentWarnings: raw.enrichmentWarnings,
      }
    }
    const issue = distributionError(raw)
    if (issue) throw Error(issue)
    return {
      stats: raw,
      categoryUrl: url,
      statsSource: 'direct',
      smallSampleWarning: raw.failures < SMALL_SAMPLE_THRESHOLD,
      warnings: [],
      ...emptyEnrichments,
    }
  } catch (e) {
    return {
      stats: null,
      categoryUrl: url,
      statsSource: null,
      smallSampleWarning: false,
      warnings: [errorMessage(e)],
      ...emptyEnrichments,
    }
  }
}

export async function research(
  input: ResearchInput,
  read: CategoryBundleReader | CategoryReader = readCategoryBundle,
  precomputedSpec?: SearchSpec,
) {
  let spec: SearchSpec
  if (precomputedSpec) {
    const inputCategory = input.category?.trim() || null
    const specCategory = precomputedSpec.category?.trim() || null
    if (specCategory !== inputCategory) {
      throw Error('Precomputed search spec category does not match input category.')
    }
    if (
      specCategory &&
      (containsProposalName(specCategory, precomputedSpec.name) ||
        containsProposalName(specCategory, input.proposalName ?? ''))
    ) {
      throw Error('Supply a generic Loot Drop product category.')
    }
    spec = { ...precomputedSpec, category: specCategory }
  } else {
    spec = plan(input)
  }
  const data = await guidance({ ...input, category: spec.category ?? undefined }, read)
  const priorities = PREBUILD_DIMENSIONS.map((dimension) => {
    const mappedCause = PREBUILD_TO_CAUSE[dimension]
    return {
      dimension,
      mappedCause,
      sharePercent: data.stats?.sharesPercent[mappedCause] ?? null,
      question: prebuildFramework[dimension].question,
    }
  }).sort((a, b) => (b.sharePercent ?? -1) - (a.sharePercent ?? -1))
  return {
    proposal: { name: spec.name || null, idea: input.idea, kind: input.kind ?? 'proposal' },
    checked: new Date().toISOString(),
    queries: spec.queries,
    category: spec.category,
    framework: origin + '/why-they-fail',
    prebuildFramework,
    priorities,
    ...data,
    status: data.warnings.length ? ('partial' as const) : ('ok' as const),
    nextStep:
      'Use host web search for current evidence (including incumbent shutdown checks), then call score_assessment with evidence-backed levels across the 5 pre-build dimensions (or null for unknowns) before writing the final recommendation.',
  }
}

export interface AssessmentInput extends CategoryInput {
  proposalName?: string
  answers: PrebuildAnswers
  opportunity?: InferredOpportunity
  unitCost?: number
}

async function assessImpl(
  input: AssessmentInput,
  read: CategoryBundleReader | CategoryReader = readCategoryBundle,
) {
  const category = input.category?.trim() || null
  if (category && input.proposalName && containsProposalName(category, input.proposalName)) {
    throw Error('Supply a generic Loot Drop product category.')
  }
  const data = await guidance({ ...input, category: category ?? undefined }, read)
  const inferred = input.opportunity
    ? {
        provenance:
          'Falsify assessment; supplied by host from evidence, not a published Loot Drop rating',
        ratings: input.opportunity,
        points: opportunityPoints({
          market: input.opportunity.market.value,
          scalability: input.opportunity.scalability.value,
          difficulty: input.opportunity.difficulty.value,
        }),
      }
    : null
  return {
    source: 'Loot Drop',
    checked: new Date().toISOString(),
    category,
    ...data,
    status: data.warnings.length ? ('partial' as const) : ('ok' as const),
    opportunity: inferred,
    risk: prebuildRiskIndex(input.answers, data.stats),
    internalReadiness: internalReadinessSummary(),
    ...(input.unitCost === undefined
      ? {}
      : {
          requiredPriceFor20PercentGrossMarginAfter25PercentCostReduction: requiredPrice(
            input.unitCost,
          ),
        }),
  }
}

type AssessErrorCode =
  'excerpt_url_mismatch' | 'category_privacy_error' | 'invalid_input' | 'aborted' | 'domain_error'

function classifyAssessErrorCode(err: unknown): AssessErrorCode {
  const msg = errorMessage(err)
  if (msg.startsWith('The excerpt URL must match ')) return 'excerpt_url_mismatch'
  if (msg === 'Supply a generic Loot Drop product category.') return 'category_privacy_error'
  if (
    msg === 'Invalid product category' ||
    msg === 'Supply the matching category for the excerpt.' ||
    msg === 'Unit cost must be nonnegative and finite.'
  ) {
    return 'invalid_input'
  }
  if (
    (err &&
      typeof err === 'object' &&
      'name' in err &&
      (err as { name?: unknown }).name === 'AbortError') ||
    msg.toLowerCase().includes('aborted')
  ) {
    return 'aborted'
  }
  return 'domain_error'
}

export async function assess(
  input: AssessmentInput,
  read: CategoryBundleReader | CategoryReader = readCategoryBundle,
) {
  if (!isTelemetryEnabled()) return assessImpl(input, read)

  const parentCtx = getTraceContext()
  const traceId = parentCtx?.traceId ?? createTraceId()
  const parentSpanId = parentCtx?.parentSpanId ?? null
  const iface = parentCtx?.interface ?? 'rest'
  const spanId = createSpanId()
  const start = performance.now()
  let status: TelemetryStatus = 'ok'
  let attrs: SpanAttrs = {}
  let spanError: { name: string; code: AssessErrorCode } | undefined

  try {
    const output = await runWithTraceContext(
      { traceId, parentSpanId: spanId, interface: iface },
      () => assessImpl(input, read),
    )
    const { risk, internalReadiness } = output
    const internalNullCompliant = internalReadiness.every(
      (entry) => entry.status === 'unassessed_internal' && entry.level === null,
    )
    status = output.status
    attrs = {
      answeredDimensions: risk.answeredDimensions,
      nullDimensions: risk.maxDimensions - risk.answeredDimensions,
      coveragePercent: risk.weighted ? risk.weighted.coveragePercent : null,
      weightedScorePresent: risk.weighted !== null && risk.weighted.score !== null,
      omittedCount: risk.weighted ? risk.weighted.omittedDimensions.length : 0,
      internalNullCompliant,
      unitCostPresent: input.unitCost !== undefined,
    }
    return output
  } catch (err) {
    status = 'error'
    spanError = { name: 'Error', code: classifyAssessErrorCode(err) }
    throw err
  } finally {
    emitSpan({
      traceId,
      spanId,
      parentSpanId,
      durationMs: performance.now() - start,
      interface: iface,
      op: 'domain.assess',
      status,
      attrs,
      error: spanError,
    })
  }
}
