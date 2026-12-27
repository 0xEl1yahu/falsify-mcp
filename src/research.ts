import { readCategory, categoryUrl, parseStats, errorMessage, origin } from './site.ts'
import {
  opportunityPoints,
  distributionError,
  riskFramework,
  riskIndex,
  requiredPrice,
} from './scoring.ts'
import type {
  CategoryReader,
  InferredOpportunity,
  ResearchInput,
  RiskAnswers,
  SearchSpec,
  CategoryInput,
} from './types.ts'
import { CAUSES } from './types.ts'

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []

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

async function guidance({ category, categoryEvidence }: CategoryInput, read: CategoryReader) {
  if (!category) {
    if (categoryEvidence) throw Error('Supply the matching category for the excerpt.')
    return { stats: null, categoryUrl: null, statsSource: null, warnings: [] }
  }
  const url = categoryUrl(category)
  if (categoryEvidence && categoryEvidence.url !== url)
    throw Error('The excerpt URL must match ' + url)
  try {
    const stats = categoryEvidence
      ? parseStats(categoryEvidence.excerpt, url)
      : await read(category)
    const issue = distributionError(stats)
    if (issue) throw Error(issue)
    return {
      stats,
      categoryUrl: url,
      statsSource: categoryEvidence ? 'host-excerpt' : 'direct',
      warnings: [],
    }
  } catch (e) {
    return { stats: null, categoryUrl: url, statsSource: null, warnings: [errorMessage(e)] }
  }
}

export async function research(input: ResearchInput, read: CategoryReader = readCategory) {
  const spec = plan(input)
  const data = await guidance(input, read)
  const priorities = CAUSES.map((cause) => ({
    cause,
    sharePercent: data.stats?.sharesPercent[cause] ?? null,
    question: riskFramework[cause].question,
  })).sort((a, b) => (b.sharePercent ?? -1) - (a.sharePercent ?? -1))
  return {
    proposal: { name: spec.name || null, idea: input.idea, kind: input.kind ?? 'proposal' },
    checked: new Date().toISOString(),
    queries: spec.queries,
    category: spec.category,
    framework: origin + '/why-they-fail',
    riskFramework,
    priorities,
    ...data,
    status: data.warnings.length ? 'partial' : 'ok',
    nextStep:
      'Use host web search for current evidence. Prioritize historical shares as advisory guidance and test the biggest uncertainty even if it has low or unknown weight.',
  }
}

export interface AssessmentInput extends CategoryInput {
  answers: RiskAnswers
  opportunity?: InferredOpportunity
  unitCost?: number
}

export async function assess(input: AssessmentInput, read: CategoryReader = readCategory) {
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
    risk: riskIndex(input.answers, data.stats),
    ...(input.unitCost === undefined
      ? {}
      : {
          requiredPriceFor20PercentGrossMarginAfter25PercentCostReduction: requiredPrice(
            input.unitCost,
          ),
        }),
  }
}
