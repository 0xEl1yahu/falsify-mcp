import { categoryUrl, parseStats, errorMessage, origin } from '../loot-drop/site.ts'
import { readCategoryBundle } from '../loot-drop/site-json.ts'
import { opportunityPoints, distributionError, requiredPrice } from './scoring.ts'
import {
  prebuildFramework,
  prebuildRiskIndex,
  internalReadinessSummary,
} from './prebuild-scoring.ts'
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

export function plan({ idea, proposalName, terms = [], category }: ResearchInput): SearchSpec {
  const implicit = idea.match(
    /^([A-Z][\w.-]*)\s+(?:is|helps|coordinates|orchestrates|provides|manages|builds|automates|lets|runs|schedules)\b/,
  )?.[1]
  const name = (proposalName || implicit || '').trim()
  const description = name
    ? idea.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ')
    : idea
  const queries = terms.slice()
  if (!queries.length) {
    const stop = new Set(
      'this that with from want build platform helps company make using would tool idea product startup project have will about'.split(
        ' ',
      ),
    )
    queries.push(...words(description).filter((w) => w.length > 3 && !stop.has(w)))
  }
  const clean = [
    ...new Set(
      queries
        .map((q) => q.trim().toLowerCase())
        .filter((q) => norm(q) && (!name || !norm(q).includes(norm(name))) && !/[:/@]/.test(q)),
    ),
  ].slice(0, 4)
  if (!clean.length && !description.trim())
    throw Error('Describe the proposal or supply functional terms.')
  // Never send the proposal name in a category path either.
  if (category && name && norm(category).includes(norm(name)))
    throw Error('Supply a generic Loot Drop product category.')
  return { name, queries: clean, category: category?.trim() || null }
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
        smallSampleWarning: stats.failures < 40,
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
      smallSampleWarning: raw.failures < 40,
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
) {
  const spec = plan(input)
  const data = await guidance(input, read)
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
    status: data.warnings.length ? 'partial' : 'ok',
    nextStep:
      'Use host web search for current evidence (including incumbent shutdown checks), then call score_assessment with evidence-backed levels across the 5 pre-build dimensions (or null for unknowns) before writing the final recommendation.',
  }
}

export interface AssessmentInput extends CategoryInput {
  answers: PrebuildAnswers
  opportunity?: InferredOpportunity
  unitCost?: number
}

export async function assess(
  input: AssessmentInput,
  read: CategoryBundleReader | CategoryReader = readCategoryBundle,
) {
  const data = await guidance(input, read)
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
    category: input.category ?? null,
    ...data,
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
