import { CAUSES } from './types.ts'
import type { CategoryStats, Cause, Difficulty, Market, Scalability, RiskAnswers } from './types.ts'

const marketPoints: Record<Market, number> = { low: 1, medium: 3, high: 5 }
const easePoints: Record<Difficulty, number> = { easy: 5, medium: 3, hard: 2 }

export function opportunityPoints(value: {
  market: Market | null
  scalability: Scalability | null
  difficulty: Difficulty | null
}) {
  return {
    market: value.market === null ? null : marketPoints[value.market],
    scalability: value.scalability,
    ease: value.difficulty === null ? null : easePoints[value.difficulty],
  }
}

export const riskFramework: Record<
  Cause,
  { name: string; anchor: string; question: string; levels: [string, string, string] }
> = {
  'No Market Need': {
    name: 'The Hallucination',
    anchor: 'no-market-need',
    question: 'How do prospective customers act without prompting?',
    levels: [
      'They actively pursue adoption or purchasing.',
      'They show interest or start pilots with continued founder involvement.',
      'They express polite interest without an independent next step.',
    ],
  },
  'Ran Out of Cash': {
    name: 'The Bonfire',
    anchor: 'ran-out-of-cash',
    question: 'Without further fundraising, how soon could the business reach profitability?',
    levels: [
      'Within 3–6 months with targeted cuts.',
      'Within 6–12 months after restructuring.',
      'Requires a fundamental business model change or more capital.',
    ],
  },
  'Team/Founder Conflict': {
    name: 'The Civil War',
    anchor: 'team-founder-conflict',
    question: 'How are major disagreements between founders resolved?',
    levels: [
      'Clear decisions, responsibilities and a tie-breaking process.',
      'Slow compromise or some unresolved decisions.',
      'Recurring unresolved disagreement or inconsistent execution.',
    ],
  },
  Competition: {
    name: 'The Crushed',
    anchor: 'competition',
    question: 'Why did customers choose competitors in the last three lost deals?',
    levels: [
      'Specific capability gaps, alongside acknowledged distinctive strengths.',
      'Price, incumbent relationships or integration despite comparable product.',
      'Reasons are unclear, or buyers cannot distinguish the products.',
    ],
  },
  'Product/Tech Failure': {
    name: 'The Lemon',
    anchor: 'product-tech-failure',
    question:
      'How does leadership respond when experienced engineers challenge production feasibility?',
    levels: [
      'Pause if necessary and investigate the concern with technical review.',
      'Listen but continue the plan, hoping additional effort will solve it.',
      'Dismiss the concern and concentrate on demonstrating the concept.',
    ],
  },
  'Legal/Regulatory': {
    name: 'The Outlaw',
    anchor: 'legal-regulatory',
    question: 'What happens under full enforcement of applicable regulations?',
    levels: [
      'Minor adjustments; economics remain viable.',
      'Material operational changes but viable core business.',
      'Shutdown or fundamental pivot required.',
    ],
  },
  'Unit Economics': {
    name: 'The Math Problem',
    anchor: 'unit-economics',
    question:
      'After a realistic 25% reduction in current unit costs, could customers accept a price giving 20% gross margin?',
    levels: [
      'Already pay that price or credible evidence of willingness.',
      'Would need a price increase of 30–60%, with hoped-for additional value.',
      'Would need more than twice current prices, or pricing has not been tested.',
    ],
  },
}

const round = (x: number) => Math.round(x * 100) / 100

export function distributionError(stats: CategoryStats) {
  const entries = Object.entries(stats.sharesPercent)
  const total = entries.reduce((sum, [, v]) => sum + v, 0)
  if (
    !Number.isInteger(stats.failures) ||
    stats.failures <= 0 ||
    !entries.length ||
    entries.some(
      ([cause, v]) => !CAUSES.includes(cause as Cause) || !Number.isFinite(v) || v < 0 || v > 100,
    ) ||
    Math.abs(total - 100) > 1
  )
    return 'Reported failure shares are missing or do not approximately sum to 100%.'
  return null
}

export function riskIndex(answers: RiskAnswers, stats: CategoryStats | null) {
  const vector = CAUSES.map((cause) => ({
    cause,
    framework: riskFramework[cause].name,
    level: answers[cause]?.level ?? null,
    evidence: answers[cause]?.evidence ?? '',
  }))
  const base = {
    vector,
    answeredDimensions: vector.filter((r) => r.level !== null).length,
    maxDimensions: CAUSES.length,
  }
  const invalid = (reason: string) => ({ ...base, weighted: null, reason })
  if (!stats) return invalid('Category statistics unavailable.')
  const issue = distributionError(stats)
  if (issue) return invalid(issue)
  const total = Object.values(stats.sharesPercent).reduce((sum, share) => sum + share, 0)
  // Reported percentages may be rounded. Omitted causes contribute zero only
  // when the reported distribution is essentially complete.
  const weights = Object.fromEntries(
    CAUSES.map((c) => [c, (stats.sharesPercent[c] ?? 0) / total]),
  ) as Record<Cause, number>
  let covered = 0
  let lower = 0
  for (const { cause, level } of vector) {
    if (level === null) continue
    covered += weights[cause]
    lower += (weights[cause] * level) / 2
  }
  const missing = Math.max(0, 1 - covered)
  const complete = missing < 1e-9
  return {
    ...base,
    weighted: {
      source: stats.url,
      historicalFailures: stats.failures,
      reportedPercentTotal: round(total),
      weights: Object.fromEntries(CAUSES.map((c) => [c, weights[c]])),
      omittedCauses: CAUSES.filter((c) => !(c in stats.sharesPercent)),
      coveragePercent: round(covered * 100),
      score: complete ? round(lower * 100) : null,
      possibleRange: [round(lower * 100), round(Math.min(1, lower + missing) * 100)],
      interpretation:
        'Industry-weighted diagnostic using native ordinal questionnaire levels and reported shares of failures. Not a probability of failure.',
    },
    reason: null,
  }
}

export function requiredPrice(unitCost: number) {
  if (!Number.isFinite(unitCost) || unitCost < 0)
    throw Error('Unit cost must be nonnegative and finite.')
  const result = (unitCost * 0.75) / 0.8
  return Object.is(result, -0) ? 0 : result
}
