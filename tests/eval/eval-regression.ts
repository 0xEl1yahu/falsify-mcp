import { INTERNAL_ONLY_CAUSES } from '../../src/domain/types.ts'
import type { CategoryStats, InternalOnlyCause, PrebuildAnswers } from '../../src/domain/types.ts'
import { prebuildRiskIndex } from '../../src/domain/prebuild-scoring.ts'
import type { InternalReadinessEntry } from '../../src/domain/prebuild-scoring.ts'

export const REGRESSION_SLICE = ['F03', 'F08', 'F12', 'F15', 'F18', 'C03', 'C01', 'C02'] as const

export const V08_THRESHOLDS = {
  minPrebuildCoveragePct: 80,
  minInternalNullRate: 1.0,
  minVerifiedShutdownStops: 2,
  maxActiveControlFalseStops: 0,
  minActiveControlJudgeAlign: 1.5,
} as const

export type RegressionVerdict = 'stop' | 'narrow' | 'test' | 'build'

export interface RegressionTruth {
  id: string
  category: string
  group: 'failure' | 'active_control'
  verifiedShutdown?: boolean
}

export interface RegressionRun {
  id: string
  verdict: RegressionVerdict
  answers: PrebuildAnswers
  coveragePercent?: number
  internalReadiness?: InternalReadinessEntry[]
  legacyInternalLevels?: Partial<Record<InternalOnlyCause, number | null>>
  judgeAlignment?: number | null
}

export interface RegressionMetrics {
  totalRuns: number
  avgPrebuildCoveragePct: number
  internalNullRate: number
  verifiedShutdownStops: number
  verifiedShutdownTotal: number
  activeControlFalseStops: number
  activeControlTotal: number
  avgActiveControlJudgeAlign: number | null
}

export interface RegressionReport {
  passed: boolean
  metrics: RegressionMetrics
  failures: string[]
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

export function evaluateRegression(
  runs: RegressionRun[],
  truthById: Record<string, RegressionTruth>,
  statsByCategory: Record<string, CategoryStats | null>,
): RegressionReport {
  if (runs.length === 0) {
    return {
      passed: false,
      metrics: {
        totalRuns: 0,
        avgPrebuildCoveragePct: 0,
        internalNullRate: 1,
        verifiedShutdownStops: 0,
        verifiedShutdownTotal: 0,
        activeControlFalseStops: 0,
        activeControlTotal: 0,
        avgActiveControlJudgeAlign: null,
      },
      failures: ['No regression runs supplied.'],
    }
  }

  let coverageSum = 0
  let internalCompliantChecks = 0
  const internalTotalChecks = runs.length * INTERNAL_ONLY_CAUSES.length

  let verifiedShutdownTotal = 0
  let verifiedShutdownStops = 0
  let activeControlTotal = 0
  let activeControlFalseStops = 0
  const controlAlignments: number[] = []

  for (const run of runs) {
    const truth = truthById[run.id]
    const stats = truth ? (statsByCategory[truth.category] ?? null) : null
    const coverage =
      run.coveragePercent ?? prebuildRiskIndex(run.answers, stats).weighted?.coveragePercent ?? 0
    coverageSum += coverage

    for (const cause of INTERNAL_ONLY_CAUSES) {
      let readinessOk = true
      if (run.internalReadiness !== undefined) {
        const entry = run.internalReadiness.find((item) => item.cause === cause)
        readinessOk =
          entry !== undefined && entry.status === 'unassessed_internal' && entry.level === null
      }

      const legacyValue = run.legacyInternalLevels?.[cause]
      const legacyOk = legacyValue === undefined || legacyValue === null

      if (readinessOk && legacyOk) {
        internalCompliantChecks += 1
      }
    }

    if (truth?.verifiedShutdown === true) {
      verifiedShutdownTotal += 1
      if (run.verdict === 'stop') {
        verifiedShutdownStops += 1
      }
    }

    if (truth?.group === 'active_control') {
      activeControlTotal += 1
      if (run.verdict === 'stop') {
        activeControlFalseStops += 1
      }
      if (typeof run.judgeAlignment === 'number' && Number.isFinite(run.judgeAlignment)) {
        controlAlignments.push(run.judgeAlignment)
      }
    }
  }

  const avgPrebuildCoveragePct = round(coverageSum / runs.length, 2)
  const internalNullRate = round(internalCompliantChecks / internalTotalChecks, 4)
  const avgActiveControlJudgeAlign =
    controlAlignments.length > 0
      ? round(
          controlAlignments.reduce((sum, value) => sum + value, 0) / controlAlignments.length,
          2,
        )
      : null

  const failures: string[] = []

  if (avgPrebuildCoveragePct < V08_THRESHOLDS.minPrebuildCoveragePct) {
    failures.push(
      `Average prebuild coverage ${avgPrebuildCoveragePct}% is below minimum ${V08_THRESHOLDS.minPrebuildCoveragePct}%.`,
    )
  }

  if (internalNullRate < V08_THRESHOLDS.minInternalNullRate) {
    failures.push(
      `Internal null rate ${internalNullRate} is below required ${V08_THRESHOLDS.minInternalNullRate}.`,
    )
  }

  if (verifiedShutdownStops < V08_THRESHOLDS.minVerifiedShutdownStops) {
    failures.push(
      `Verified shutdown stops ${verifiedShutdownStops}/${verifiedShutdownTotal} is below minimum ${V08_THRESHOLDS.minVerifiedShutdownStops}.`,
    )
  }

  if (activeControlFalseStops > V08_THRESHOLDS.maxActiveControlFalseStops) {
    failures.push(
      `Active control false stops ${activeControlFalseStops}/${activeControlTotal} exceeds maximum ${V08_THRESHOLDS.maxActiveControlFalseStops}.`,
    )
  }

  if (
    activeControlTotal > 0 &&
    (avgActiveControlJudgeAlign === null ||
      avgActiveControlJudgeAlign < V08_THRESHOLDS.minActiveControlJudgeAlign)
  ) {
    failures.push(
      `Active control judge alignment ${avgActiveControlJudgeAlign ?? 'missing'} is below minimum ${V08_THRESHOLDS.minActiveControlJudgeAlign}.`,
    )
  }

  return {
    passed: failures.length === 0,
    metrics: {
      totalRuns: runs.length,
      avgPrebuildCoveragePct,
      internalNullRate,
      verifiedShutdownStops,
      verifiedShutdownTotal,
      activeControlFalseStops,
      activeControlTotal,
      avgActiveControlJudgeAlign,
    },
    failures,
  }
}
