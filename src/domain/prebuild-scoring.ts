import { distributionError } from './scoring.ts'
import { INTERNAL_ONLY_CAUSES, PREBUILD_DIMENSIONS, PREBUILD_TO_CAUSE } from './types.ts'
import type {
  CategoryStats,
  Cause,
  InternalOnlyCause,
  PrebuildAnswers,
  PrebuildDimension,
  RiskLevel,
} from './types.ts'

export interface PrebuildDimensionSpec {
  cause: Cause
  question: string
  levels: [string, string, string]
}

export const prebuildFramework: Record<PrebuildDimension, PrebuildDimensionSpec> = {
  'Market Crowding & Differentiation': {
    cause: PREBUILD_TO_CAUSE['Market Crowding & Differentiation'],
    question:
      'How crowded is the target segment with active paid, OSS, or bundled incumbents, and what distinct moat exists?',
    levels: [
      'Few direct rivals, clear structural moat, or underserved niche with validated paid demand.',
      'Profitable paid/indie incumbents exist; crowded but healthy paid market where a lean wedge or positioning can compete.',
      'Winner-take-all market crushed by free/bundled platform defaults or an identical direct precedent already shut down.',
    ],
  },
  'Buyer Pain & Switching Urgency': {
    cause: PREBUILD_TO_CAUSE['Buyer Pain & Switching Urgency'],
    question:
      'Is there public evidence of costly workarounds, spend, complaints, or urgent buying triggers for this job?',
    levels: [
      'Documented spend, migrations, or costly incidents.',
      'Clear pain, weak switching urgency vs. DIY/status quo.',
      'Nice-to-have or incumbents already solve it well enough.',
    ],
  },
  'Structural Unit Economics': {
    cause: PREBUILD_TO_CAUSE['Structural Unit Economics'],
    question:
      'Do public incumbent pricing, margins, CAC/frequency, and compute/logistics costs support profitable unit economics?',
    levels: [
      'Public pricing supports healthy margins & repeat/high-AOV economics.',
      'Tight or channel-dependent margins needing careful wedge.',
      'Compressed/negative category margins or proven unsustainable precedent.',
    ],
  },
  'Technical & Distribution Feasibility': {
    cause: PREBUILD_TO_CAUSE['Technical & Distribution Feasibility'],
    question:
      'Are core technical requirements proven and is there a realistic acquisition channel without platform gatekeeper dependency?',
    levels: [
      'Proven tech & reachable channel.',
      'Solvable but non-trivial integration, accuracy, or anti-bot/channel friction.',
      'Unproven science/tech or fatal single-platform dependency.',
    ],
  },
  'Legal & Regulatory Exposure': {
    cause: PREBUILD_TO_CAUSE['Legal & Regulatory Exposure'],
    question:
      'Under full enforcement of applicable regulations, licensing, privacy, or IP rules, can the core model operate?',
    levels: [
      'Standard compliance; minor adjustments.',
      'Material compliance cost/design limits, viable core.',
      'Prohibitive licensing, statutory liability, or shutdown/pivot risk.',
    ],
  },
}

export interface PrebuildVectorEntry {
  dimension: PrebuildDimension
  mappedCause: Cause
  level: RiskLevel
  evidence: string
}

export interface PrebuildWeightedResult {
  source: string
  historicalFailures: number
  reportedExternalPercentTotal: number
  excludedInternalWeightPercent: number
  weights: Record<PrebuildDimension, number>
  omittedDimensions: PrebuildDimension[]
  coveragePercent: number
  score: number | null
  possibleRange: [number, number]
  interpretation: string
}

export interface PrebuildRiskResult {
  vector: PrebuildVectorEntry[]
  answeredDimensions: number
  maxDimensions: number
  unweightedScore: number | null
  weighted: PrebuildWeightedResult | null
  reason: string | null
}

export interface InternalReadinessEntry {
  cause: InternalOnlyCause
  status: 'unassessed_internal'
  level: null
  note: string
}

const round = (x: number) => Math.round(x * 100) / 100

export function prebuildRiskIndex(
  answers: PrebuildAnswers,
  stats: CategoryStats | null,
): PrebuildRiskResult {
  const vector: PrebuildVectorEntry[] = PREBUILD_DIMENSIONS.map((dimension) => ({
    dimension,
    mappedCause: PREBUILD_TO_CAUSE[dimension],
    level: answers[dimension]?.level ?? null,
    evidence: answers[dimension]?.evidence ?? '',
  }))
  const answeredLevels = vector.filter((v) => v.level !== null)
  const answeredDimensions = answeredLevels.length
  const maxDimensions = PREBUILD_DIMENSIONS.length
  const unweightedScore =
    answeredLevels.length > 0
      ? round(
          answeredLevels.reduce((s, v) => s + ((v.level ?? 0) / 2) * 100, 0) /
            answeredLevels.length,
        )
      : null
  const base = { vector, answeredDimensions, maxDimensions, unweightedScore }
  const invalid = (reason: string): PrebuildRiskResult => ({ ...base, weighted: null, reason })
  if (!stats) return invalid('Category statistics unavailable.')
  const issue = distributionError(stats)
  if (issue) return invalid(issue)

  const totalAll = Object.values(stats.sharesPercent).reduce((s, v) => s + (v ?? 0), 0)
  const internalTotal = INTERNAL_ONLY_CAUSES.reduce((s, c) => s + (stats.sharesPercent[c] ?? 0), 0)
  const externalTotal = PREBUILD_DIMENSIONS.reduce(
    (s, d) => s + (stats.sharesPercent[PREBUILD_TO_CAUSE[d]] ?? 0),
    0,
  )
  if (externalTotal <= 0)
    return invalid('Category has no externally verifiable failure shares to weight.')

  const excludedInternalWeightPercent = totalAll > 0 ? round((internalTotal / totalAll) * 100) : 0
  const reportedExternalPercentTotal = totalAll > 0 ? round((externalTotal / totalAll) * 100) : 0
  const weights = Object.fromEntries(
    PREBUILD_DIMENSIONS.map((d) => [
      d,
      (stats.sharesPercent[PREBUILD_TO_CAUSE[d]] ?? 0) / externalTotal,
    ]),
  ) as Record<PrebuildDimension, number>
  const omittedDimensions = PREBUILD_DIMENSIONS.filter(
    (d) => !(PREBUILD_TO_CAUSE[d] in stats.sharesPercent),
  )

  let covered = 0
  let lower = 0
  for (const { dimension, level } of vector) {
    if (level === null) continue
    covered += weights[dimension]
    lower += (weights[dimension] * level) / 2
  }
  const missing = Math.max(0, 1 - covered)
  const complete = missing < 1e-9

  return {
    ...base,
    weighted: {
      source: stats.url,
      historicalFailures: stats.failures,
      reportedExternalPercentTotal,
      excludedInternalWeightPercent,
      weights,
      omittedDimensions,
      coveragePercent: complete ? 100 : Math.min(99.99, round(covered * 100)),
      score: complete ? round(lower * 100) : null,
      possibleRange: [round(lower * 100), round(Math.min(1, lower + missing) * 100)],
      interpretation:
        'Re-normalized pre-build diagnostic across the 5 externally verifiable dimensions, excluding internal-only failure causes. Not a probability of failure.',
    },
    reason: null,
  }
}

const internalNotes: Record<InternalOnlyCause, string> = {
  'Ran Out of Cash':
    'Requires internal founder/company operating data (runway, burn, fundraising capacity) and is intentionally excluded from pre-build scoring.',
  'Team/Founder Conflict':
    'Requires internal founder/company operating data (governance, decision process, team dynamics) and is intentionally excluded from pre-build scoring.',
}

export function internalReadinessSummary(): InternalReadinessEntry[] {
  return INTERNAL_ONLY_CAUSES.map((cause) => ({
    cause,
    status: 'unassessed_internal' as const,
    level: null,
    note: internalNotes[cause],
  }))
}
