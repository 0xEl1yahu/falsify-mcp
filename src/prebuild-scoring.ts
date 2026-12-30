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
    question: 'Stub question',
    levels: ['Stub 0', 'Stub 1', 'Stub 2'],
  },
  'Buyer Pain & Switching Urgency': {
    cause: PREBUILD_TO_CAUSE['Buyer Pain & Switching Urgency'],
    question: 'Stub question',
    levels: ['Stub 0', 'Stub 1', 'Stub 2'],
  },
  'Structural Unit Economics': {
    cause: PREBUILD_TO_CAUSE['Structural Unit Economics'],
    question: 'Stub question',
    levels: ['Stub 0', 'Stub 1', 'Stub 2'],
  },
  'Technical & Distribution Feasibility': {
    cause: PREBUILD_TO_CAUSE['Technical & Distribution Feasibility'],
    question: 'Stub question',
    levels: ['Stub 0', 'Stub 1', 'Stub 2'],
  },
  'Legal & Regulatory Exposure': {
    cause: PREBUILD_TO_CAUSE['Legal & Regulatory Exposure'],
    question: 'Stub question',
    levels: ['Stub 0', 'Stub 1', 'Stub 2'],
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

export function prebuildRiskIndex(
  answers: PrebuildAnswers,
  _stats: CategoryStats | null,
): PrebuildRiskResult {
  const vector: PrebuildVectorEntry[] = PREBUILD_DIMENSIONS.map((dimension) => ({
    dimension,
    mappedCause: PREBUILD_TO_CAUSE[dimension],
    level: answers[dimension]?.level ?? null,
    evidence: answers[dimension]?.evidence ?? '',
  }))
  return {
    vector,
    answeredDimensions: vector.filter((v) => v.level !== null).length,
    maxDimensions: PREBUILD_DIMENSIONS.length,
    unweightedScore: null,
    weighted: null,
    reason: 'stub',
  }
}

export function internalReadinessSummary(): InternalReadinessEntry[] {
  return INTERNAL_ONLY_CAUSES.map((cause) => ({
    cause,
    status: 'unassessed_internal' as const,
    level: null,
    note: 'Requires internal company operating data; excluded from pre-build scoring.',
  }))
}
