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
  statsUnavailableCount: number
}

export interface RegressionReport {
  passed: boolean
  metrics: RegressionMetrics
  failures: string[]
}

const INTERNAL_CAUSE_SET = new Set<string>(INTERNAL_ONLY_CAUSES)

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
        internalNullRate: 0,
        verifiedShutdownStops: 0,
        verifiedShutdownTotal: 0,
        activeControlFalseStops: 0,
        activeControlTotal: 0,
        avgActiveControlJudgeAlign: null,
        statsUnavailableCount: 0,
      },
      failures: ['No regression runs supplied.'],
    }
  }

  const failures: string[] = []
  const seenIds = new Set<string>()
  const duplicateIds = new Set<string>()
  const unknownIds = new Set<string>()
  const statsUnavailableIds: string[] = []
  const missingControlAlignmentIds: string[] = []

  let coverageSum = 0
  let statsUnavailableCount = 0
  let internalCompliantChecks = 0
  const internalTotalChecks = runs.length * INTERNAL_ONLY_CAUSES.length

  let verifiedShutdownTotal = 0
  let verifiedShutdownStops = 0
  let activeControlTotal = 0
  let activeControlFalseStops = 0
  const controlAlignments: number[] = []

  for (const run of runs) {
    if (seenIds.has(run.id)) {
      duplicateIds.add(run.id)
    } else {
      seenIds.add(run.id)
    }

    const hasTruth = Object.hasOwn(truthById, run.id)
    if (!hasTruth) {
      unknownIds.add(run.id)
    }
    const truth = hasTruth ? truthById[run.id] : undefined
    const stats =
      truth && Object.hasOwn(statsByCategory, truth.category)
        ? (statsByCategory[truth.category] ?? null)
        : null

    if (run.coveragePercent !== undefined) {
      if (
        typeof run.coveragePercent !== 'number' ||
        !Number.isFinite(run.coveragePercent) ||
        run.coveragePercent < 0 ||
        run.coveragePercent > 100
      ) {
        failures.push(
          `Run "${run.id}" has invalid coveragePercent (${String(run.coveragePercent)}); expected a finite number in [0, 100].`,
        )
      } else {
        coverageSum += run.coveragePercent
      }
    } else if (truth === undefined) {
      // Unknown run ID is already recorded in unknownIds; do not count as stats unavailable.
    } else if (stats === null) {
      statsUnavailableCount += 1
      statsUnavailableIds.push(run.id)
    } else {
      const computedCoverage = prebuildRiskIndex(run.answers, stats).weighted?.coveragePercent ?? 0
      if (!Number.isFinite(computedCoverage) || computedCoverage < 0 || computedCoverage > 100) {
        failures.push(
          `Run "${run.id}" computed invalid coverage (${String(computedCoverage)}); expected a finite number in [0, 100].`,
        )
      } else {
        coverageSum += computedCoverage
      }
    }

    const hasReadiness = run.internalReadiness !== undefined
    const hasLegacy = run.legacyInternalLevels !== undefined

    if (!hasReadiness && !hasLegacy) {
      failures.push(`Run "${run.id}" omits both internalReadiness and legacyInternalLevels.`)
    } else {
      const entriesByCause = new Map<string, InternalReadinessEntry[]>()
      let readinessMalformed = false
      if (hasReadiness) {
        if (!Array.isArray(run.internalReadiness)) {
          readinessMalformed = true
          failures.push(`Run "${run.id}" has malformed internalReadiness; expected an array.`)
        } else {
          const unexpectedCauses: string[] = []
          let malformedEntryCount = 0
          for (const entry of run.internalReadiness) {
            if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
              readinessMalformed = true
              malformedEntryCount += 1
              continue
            }
            if (!INTERNAL_CAUSE_SET.has(entry.cause)) {
              unexpectedCauses.push(String(entry.cause))
              continue
            }
            const existing = entriesByCause.get(entry.cause)
            if (existing) {
              existing.push(entry)
            } else {
              entriesByCause.set(entry.cause, [entry])
            }
          }
          if (malformedEntryCount > 0) {
            failures.push(
              `Run "${run.id}" has ${malformedEntryCount} malformed internalReadiness entr${malformedEntryCount === 1 ? 'y' : 'ies'}; expected objects.`,
            )
          }
          if (unexpectedCauses.length > 0) {
            failures.push(
              `Run "${run.id}" has unexpected internalReadiness entries: ${unexpectedCauses.join(', ')}.`,
            )
          }
        }
      }

      let legacyMalformed = false
      let legacyHasUnexpectedKeys = false
      let legacyRecord: Record<string, unknown> | undefined
      if (hasLegacy) {
        if (
          typeof run.legacyInternalLevels !== 'object' ||
          run.legacyInternalLevels === null ||
          Array.isArray(run.legacyInternalLevels)
        ) {
          legacyMalformed = true
          failures.push(
            `Run "${run.id}" has malformed legacyInternalLevels; expected a plain object.`,
          )
        } else {
          legacyRecord = run.legacyInternalLevels as Record<string, unknown>
          const unexpectedLegacyKeys = Object.keys(legacyRecord).filter(
            (key) => !INTERNAL_CAUSE_SET.has(key),
          )
          if (unexpectedLegacyKeys.length > 0) {
            legacyHasUnexpectedKeys = true
            failures.push(
              `Run "${run.id}" has unexpected legacyInternalLevels keys: ${unexpectedLegacyKeys.join(', ')}.`,
            )
          }
        }
      }

      for (const cause of INTERNAL_ONLY_CAUSES) {
        let readinessOk = true
        if (hasReadiness) {
          if (readinessMalformed) {
            readinessOk = false
          } else {
            const matches = entriesByCause.get(cause) ?? []
            if (matches.length === 0) {
              readinessOk = false
              failures.push(`Run "${run.id}" is missing internalReadiness entry for "${cause}".`)
            } else if (matches.length > 1) {
              readinessOk = false
              failures.push(
                `Run "${run.id}" has duplicate internalReadiness entries for "${cause}" (count=${matches.length}).`,
              )
            } else {
              const entry = matches[0]
              readinessOk = entry.status === 'unassessed_internal' && entry.level === null
              if (!readinessOk) {
                failures.push(
                  `Run "${run.id}" has invalid internalReadiness entry for "${cause}" (status=${String(entry.status)}, level=${String(entry.level)}).`,
                )
              }
            }
          }
        }

        let legacyOk = true
        if (hasLegacy) {
          if (legacyMalformed || legacyHasUnexpectedKeys || legacyRecord === undefined) {
            legacyOk = false
          } else {
            const hasOwnCause = Object.hasOwn(legacyRecord, cause)
            const legacyValue = hasOwnCause ? legacyRecord[cause] : undefined
            if (!hasReadiness) {
              if (!hasOwnCause) {
                legacyOk = false
                failures.push(
                  `Run "${run.id}" is missing legacyInternalLevels entry for "${cause}".`,
                )
              } else if (legacyValue !== null) {
                legacyOk = false
                failures.push(
                  `Run "${run.id}" has non-null legacyInternalLevels entry for "${cause}" (${String(legacyValue)}).`,
                )
              }
            } else if (hasOwnCause && legacyValue !== undefined && legacyValue !== null) {
              legacyOk = false
              failures.push(
                `Run "${run.id}" has non-null legacyInternalLevels entry for "${cause}" (${String(legacyValue)}).`,
              )
            }
          }
        }

        if (readinessOk && legacyOk) {
          internalCompliantChecks += 1
        }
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
      if (run.judgeAlignment === undefined || run.judgeAlignment === null) {
        missingControlAlignmentIds.push(run.id)
      } else if (
        typeof run.judgeAlignment !== 'number' ||
        !Number.isFinite(run.judgeAlignment) ||
        run.judgeAlignment < 0 ||
        run.judgeAlignment > 2
      ) {
        failures.push(
          `Run "${run.id}" has invalid judgeAlignment (${String(run.judgeAlignment)}); expected a finite number in [0, 2].`,
        )
      } else {
        controlAlignments.push(run.judgeAlignment)
      }
    }
  }

  if (duplicateIds.size > 0) {
    failures.push(`Duplicate regression run IDs: ${[...duplicateIds].join(', ')}.`)
  }

  if (unknownIds.size > 0) {
    failures.push(`Unknown regression run IDs not in truthById: ${[...unknownIds].join(', ')}.`)
  }

  const missingSliceIds = REGRESSION_SLICE.filter((id) => !seenIds.has(id))
  if (missingSliceIds.length > 0) {
    failures.push(`Missing required REGRESSION_SLICE IDs: ${missingSliceIds.join(', ')}.`)
  }

  if (statsUnavailableCount > 0) {
    failures.push(
      `Stats unavailable for ${statsUnavailableCount} run(s) without explicit coveragePercent: ${statsUnavailableIds.join(', ')}.`,
    )
  }

  if (missingControlAlignmentIds.length > 0) {
    failures.push(
      `Active control run(s) missing judgeAlignment: ${missingControlAlignmentIds.join(', ')}.`,
    )
  }

  const rawAvgPrebuildCoveragePct = coverageSum / runs.length
  const avgPrebuildCoveragePct = round(rawAvgPrebuildCoveragePct, 2)
  const rawInternalNullRate = internalCompliantChecks / internalTotalChecks
  const internalNullRate = round(rawInternalNullRate, 4)
  const rawAvgActiveControlJudgeAlign =
    controlAlignments.length > 0
      ? controlAlignments.reduce((sum, value) => sum + value, 0) / controlAlignments.length
      : null
  const avgActiveControlJudgeAlign =
    rawAvgActiveControlJudgeAlign !== null ? round(rawAvgActiveControlJudgeAlign, 2) : null

  if (rawAvgPrebuildCoveragePct < V08_THRESHOLDS.minPrebuildCoveragePct) {
    const displayCoverage =
      avgPrebuildCoveragePct === V08_THRESHOLDS.minPrebuildCoveragePct
        ? rawAvgPrebuildCoveragePct
        : avgPrebuildCoveragePct
    failures.push(
      `Average prebuild coverage ${displayCoverage}% is below minimum ${V08_THRESHOLDS.minPrebuildCoveragePct}%.`,
    )
  }

  if (rawInternalNullRate < V08_THRESHOLDS.minInternalNullRate) {
    const displayRate =
      internalNullRate === V08_THRESHOLDS.minInternalNullRate
        ? rawInternalNullRate
        : internalNullRate
    failures.push(
      `Internal null rate ${displayRate} is below required ${V08_THRESHOLDS.minInternalNullRate}.`,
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

  if (activeControlTotal === 0) {
    failures.push('No active control runs supplied; cannot verify false stops or judge alignment.')
  } else if (
    rawAvgActiveControlJudgeAlign === null ||
    rawAvgActiveControlJudgeAlign < V08_THRESHOLDS.minActiveControlJudgeAlign
  ) {
    const displayAlign =
      rawAvgActiveControlJudgeAlign === null
        ? 'missing'
        : avgActiveControlJudgeAlign === V08_THRESHOLDS.minActiveControlJudgeAlign
          ? rawAvgActiveControlJudgeAlign
          : avgActiveControlJudgeAlign
    failures.push(
      `Active control judge alignment ${displayAlign} is below minimum ${V08_THRESHOLDS.minActiveControlJudgeAlign}.`,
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
      statsUnavailableCount,
    },
    failures,
  }
}
