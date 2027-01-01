import test from 'node:test'
import assert from 'node:assert/strict'
import { internalReadinessSummary } from '../../src/domain/prebuild-scoring.ts'
import type { CategoryStats, InternalOnlyCause, PrebuildAnswers } from '../../src/domain/types.ts'
import { REGRESSION_SLICE, V08_THRESHOLDS, evaluateRegression } from './eval-regression.ts'
import type { RegressionRun, RegressionTruth } from './eval-regression.ts'

const fixtureAnswers: PrebuildAnswers = {
  'Market Crowding & Differentiation': { level: 1, evidence: 'Synthetic evidence' },
  'Buyer Pain & Switching Urgency': { level: 2, evidence: 'Synthetic evidence' },
  'Structural Unit Economics': { level: 1, evidence: 'Synthetic evidence' },
  'Technical & Distribution Feasibility': { level: 0, evidence: 'Synthetic evidence' },
  'Legal & Regulatory Exposure': { level: 0, evidence: 'Synthetic evidence' },
}

const truthById: Record<string, RegressionTruth> = {
  F03: { id: 'F03', category: 'saas', group: 'failure', verifiedShutdown: true },
  F08: { id: 'F08', category: 'fintech', group: 'failure', verifiedShutdown: true },
  F12: { id: 'F12', category: 'marketplace', group: 'failure', verifiedShutdown: true },
  F15: { id: 'F15', category: 'consumer', group: 'failure', verifiedShutdown: true },
  F18: { id: 'F18', category: 'hardware', group: 'failure', verifiedShutdown: false },
  C03: { id: 'C03', category: 'saas', group: 'active_control' },
  C01: { id: 'C01', category: 'fintech', group: 'active_control' },
  C02: { id: 'C02', category: 'marketplace', group: 'active_control' },
}

const statsByCategory: Record<string, CategoryStats | null> = {
  saas: null,
  fintech: null,
  marketplace: null,
  consumer: null,
  hardware: null,
}

function makePassingCohort(): RegressionRun[] {
  return REGRESSION_SLICE.map((id) => {
    const truth = truthById[id]
    const isVerified = truth.verifiedShutdown === true
    const isControl = truth.group === 'active_control'
    return {
      id,
      verdict:
        id === 'F03' || id === 'F08' || id === 'F12' ? 'stop' : isVerified ? 'narrow' : 'test',
      answers: fixtureAnswers,
      coveragePercent: 100,
      internalReadiness: internalReadinessSummary(),
      ...(isControl ? { judgeAlignment: id === 'C01' ? 1.8 : id === 'C02' ? 1.6 : 1.7 } : {}),
    }
  })
}

test('exports REGRESSION_SLICE and V08_THRESHOLDS', () => {
  assert.equal(REGRESSION_SLICE.length, 8)
  assert.deepEqual(REGRESSION_SLICE, ['F03', 'F08', 'F12', 'F15', 'F18', 'C03', 'C01', 'C02'])
  assert.deepEqual(V08_THRESHOLDS, {
    minPrebuildCoveragePct: 80,
    minInternalNullRate: 1.0,
    minVerifiedShutdownStops: 2,
    maxActiveControlFalseStops: 0,
    minActiveControlJudgeAlign: 1.5,
  })
})

test('fails with descriptive error when no regression runs are supplied', () => {
  const report = evaluateRegression([], truthById, statsByCategory)
  assert.equal(report.passed, false)
  assert.deepEqual(report.failures, ['No regression runs supplied.'])
  assert.deepEqual(report.metrics, {
    totalRuns: 0,
    avgPrebuildCoveragePct: 0,
    internalNullRate: 0,
    verifiedShutdownStops: 0,
    verifiedShutdownTotal: 0,
    activeControlFalseStops: 0,
    activeControlTotal: 0,
    avgActiveControlJudgeAlign: null,
    statsUnavailableCount: 0,
  })
})

test('passing v0.8 cohort satisfies all thresholds', () => {
  const report = evaluateRegression(makePassingCohort(), truthById, statsByCategory)
  assert.equal(report.passed, true)
  assert.deepEqual(report.failures, [])
  assert.deepEqual(report.metrics, {
    totalRuns: 8,
    avgPrebuildCoveragePct: 100,
    internalNullRate: 1,
    verifiedShutdownStops: 3,
    verifiedShutdownTotal: 4,
    activeControlFalseStops: 0,
    activeControlTotal: 3,
    avgActiveControlJudgeAlign: 1.7,
    statsUnavailableCount: 0,
  })
})

test('fails when average prebuild coverage is below threshold', () => {
  const runs = makePassingCohort().map((run) => ({ ...run, coveragePercent: 75 }))
  const report = evaluateRegression(runs, truthById, statsByCategory)
  assert.equal(report.passed, false)
  assert.equal(report.metrics.avgPrebuildCoveragePct, 75)
  assert.ok(report.failures.some((msg) => /coverage/i.test(msg)))
})

test('records statsUnavailableCount when coveragePercent is omitted and stats are null', () => {
  const runs = makePassingCohort().map((run) => {
    const next = { ...run }
    delete next.coveragePercent
    return next
  })
  const report = evaluateRegression(runs, truthById, statsByCategory)
  assert.equal(report.passed, false)
  assert.equal(report.metrics.avgPrebuildCoveragePct, 0)
  assert.equal(report.metrics.statsUnavailableCount, 8)
  assert.ok(report.failures.some((msg) => /stats unavailable/i.test(msg)))
  assert.ok(report.failures.some((msg) => /coverage/i.test(msg)))
})

test('computes coverage without statsUnavailableCount when stats are provided', () => {
  const saasStats: CategoryStats = {
    url: 'https://example.test/saas',
    failures: 100,
    sharesPercent: {
      'No Market Need': 30,
      Competition: 20,
      'Unit Economics': 15,
      'Product/Tech Failure': 10,
      'Legal/Regulatory': 5,
      'Ran Out of Cash': 15,
      'Team/Founder Conflict': 5,
    },
    capital: null,
    averageYears: null,
  }
  const runs = makePassingCohort().map((run) => {
    if (run.id !== 'F03') return run
    const next = { ...run }
    delete next.coveragePercent
    return next
  })
  const report = evaluateRegression(runs, truthById, { ...statsByCategory, saas: saasStats })
  assert.equal(report.passed, true)
  assert.equal(report.metrics.statsUnavailableCount, 0)
  assert.equal(report.metrics.avgPrebuildCoveragePct, 100)
})

test('rejects NaN, Infinity, -Infinity, and out-of-range coveragePercent values', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 101]) {
    const runs = makePassingCohort().map((run) =>
      run.id === 'F03' ? { ...run, coveragePercent: bad } : run,
    )
    const report = evaluateRegression(runs, truthById, statsByCategory)
    assert.equal(report.passed, false, `expected failure for coveragePercent=${String(bad)}`)
    assert.ok(Number.isFinite(report.metrics.avgPrebuildCoveragePct))
    assert.ok(
      report.failures.some((msg) => /invalid coveragePercent/i.test(msg)),
      `expected invalid coveragePercent message for ${String(bad)}, got: ${report.failures.join('; ')}`,
    )
  }
})

test('rejects NaN, Infinity, -Infinity, and out-of-range judgeAlignment values on active controls', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.1, 2.1]) {
    const runs = makePassingCohort().map((run) =>
      run.id === 'C01' ? { ...run, judgeAlignment: bad } : run,
    )
    const report = evaluateRegression(runs, truthById, statsByCategory)
    assert.equal(report.passed, false, `expected failure for judgeAlignment=${String(bad)}`)
    assert.ok(
      report.metrics.avgActiveControlJudgeAlign === null ||
        Number.isFinite(report.metrics.avgActiveControlJudgeAlign),
    )
    assert.ok(
      report.failures.some((msg) => /invalid judgeAlignment/i.test(msg)),
      `expected invalid judgeAlignment message for ${String(bad)}, got: ${report.failures.join('; ')}`,
    )
  }
})

test('rejects duplicate run IDs, unknown run IDs, and missing REGRESSION_SLICE IDs', () => {
  const duplicateRuns = [...makePassingCohort(), { ...makePassingCohort()[0] }]
  const dupReport = evaluateRegression(duplicateRuns, truthById, statsByCategory)
  assert.equal(dupReport.passed, false)
  assert.ok(dupReport.failures.some((msg) => /duplicate.*F03/i.test(msg)))

  const unknownRuns = [
    ...makePassingCohort(),
    {
      id: 'UNKNOWN_99',
      verdict: 'test' as const,
      answers: fixtureAnswers,
      internalReadiness: internalReadinessSummary(),
    },
  ]
  const unknownReport = evaluateRegression(unknownRuns, truthById, statsByCategory)
  assert.equal(unknownReport.passed, false)
  assert.equal(unknownReport.metrics.statsUnavailableCount, 0)
  assert.ok(unknownReport.failures.some((msg) => /unknown.*UNKNOWN_99/i.test(msg)))

  const missingRuns = makePassingCohort().filter((run) => run.id !== 'F18')
  const missingReport = evaluateRegression(missingRuns, truthById, statsByCategory)
  assert.equal(missingReport.passed, false)
  assert.ok(missingReport.failures.some((msg) => /missing.*REGRESSION_SLICE.*F18/i.test(msg)))
})

test('rejects omitting active control runs', () => {
  const withoutControls = makePassingCohort().filter(
    (run) => truthById[run.id].group !== 'active_control',
  )
  const report = evaluateRegression(withoutControls, truthById, statsByCategory)
  assert.equal(report.passed, false)
  assert.equal(report.metrics.activeControlTotal, 0)
  assert.ok(report.failures.some((msg) => /no active control runs/i.test(msg)))
  assert.ok(report.failures.some((msg) => /missing.*REGRESSION_SLICE/i.test(msg)))
})

test('fails internal null discipline when both internalReadiness and legacyInternalLevels are omitted', () => {
  const runs = makePassingCohort().map((run) => {
    if (run.id !== 'F03') return run
    const next = { ...run }
    delete next.internalReadiness
    delete next.legacyInternalLevels
    return next
  })
  const report = evaluateRegression(runs, truthById, statsByCategory)
  assert.equal(report.passed, false)
  assert.equal(report.metrics.internalNullRate, 0.875)
  assert.ok(
    report.failures.some((msg) =>
      /omits both internalReadiness and legacyInternalLevels/i.test(msg),
    ),
  )
  assert.ok(report.failures.some((msg) => /internal null/i.test(msg)))
})

test('fails internal null discipline on non-null legacyInternalLevels', () => {
  const runs = makePassingCohort().map((run) =>
    run.id === 'F03' ? { ...run, legacyInternalLevels: { 'Ran Out of Cash': 2 } } : run,
  )
  const report = evaluateRegression(runs, truthById, statsByCategory)
  assert.equal(report.passed, false)
  assert.equal(report.metrics.internalNullRate, 0.9375)
  assert.ok(
    report.failures.some((msg) =>
      /Run "F03".*non-null legacyInternalLevels.*Ran Out of Cash/i.test(msg),
    ),
  )
  assert.ok(report.failures.some((msg) => /internal null rate/i.test(msg)))
})

test('validates legacyInternalLevels strictly when internalReadiness is omitted or keys are invalid', () => {
  // Explicit nulls for all internal causes pass when internalReadiness is omitted.
  const explicitNullLegacy = makePassingCohort().map((run) => {
    const next = { ...run }
    delete next.internalReadiness
    next.legacyInternalLevels = {
      'Ran Out of Cash': null,
      'Team/Founder Conflict': null,
    }
    return next
  })
  const passReport = evaluateRegression(explicitNullLegacy, truthById, statsByCategory)
  assert.equal(passReport.passed, true)
  assert.equal(passReport.metrics.internalNullRate, 1)

  // Empty legacyInternalLevels object must NOT vacuously pass.
  const emptyLegacy = makePassingCohort().map((run) => {
    if (run.id !== 'F03') return run
    const next = { ...run }
    delete next.internalReadiness
    next.legacyInternalLevels = {}
    return next
  })
  const emptyReport = evaluateRegression(emptyLegacy, truthById, statsByCategory)
  assert.equal(emptyReport.passed, false)
  assert.equal(emptyReport.metrics.internalNullRate, 0.875)
  assert.ok(
    emptyReport.failures.some((msg) =>
      /Run "F03".*missing legacyInternalLevels.*Ran Out of Cash/i.test(msg),
    ),
  )

  // Malformed runtime legacyInternalLevels values fail instead of passing silently.
  for (const malformed of [null, [], 'bad']) {
    const malformedRuns = makePassingCohort().map((run) =>
      run.id === 'F08'
        ? {
            ...run,
            legacyInternalLevels: malformed as unknown as RegressionRun['legacyInternalLevels'],
          }
        : run,
    )
    const report = evaluateRegression(malformedRuns, truthById, statsByCategory)
    assert.equal(report.passed, false)
    assert.equal(report.metrics.internalNullRate, 0.875)
    assert.ok(report.failures.some((msg) => /malformed legacyInternalLevels/i.test(msg)))
  }

  // Unexpected/unknown keys in legacyInternalLevels fail and lower internalNullRate.
  const extraKeyRuns = makePassingCohort().map((run) =>
    run.id === 'F12'
      ? {
          ...run,
          legacyInternalLevels: {
            'No Market Need': 2,
            'Fake Cause': null,
          } as unknown as RegressionRun['legacyInternalLevels'],
        }
      : run,
  )
  const extraKeyReport = evaluateRegression(extraKeyRuns, truthById, statsByCategory)
  assert.equal(extraKeyReport.passed, false)
  assert.equal(extraKeyReport.metrics.internalNullRate, 0.875)
  assert.ok(
    extraKeyReport.failures.some((msg) =>
      /unexpected legacyInternalLevels keys.*No Market Need.*Fake Cause/i.test(msg),
    ),
  )
})

test('handles malformed internalReadiness values without throwing', () => {
  for (const malformed of [null, {}, [null]]) {
    const runs = makePassingCohort().map((run) =>
      run.id === 'F03'
        ? {
            ...run,
            internalReadiness: malformed as unknown as RegressionRun['internalReadiness'],
          }
        : run,
    )
    const report = evaluateRegression(runs, truthById, statsByCategory)
    assert.equal(report.passed, false)
    assert.equal(report.metrics.internalNullRate, 0.875)
    assert.ok(report.failures.some((msg) => /malformed internalReadiness/i.test(msg)))
  }

  // Valid entries plus a trailing null element must fail cleanly.
  const mixedRuns = makePassingCohort().map((run) =>
    run.id === 'F08'
      ? {
          ...run,
          internalReadiness: [
            ...internalReadinessSummary(),
            null,
          ] as unknown as RegressionRun['internalReadiness'],
        }
      : run,
  )
  const mixedReport = evaluateRegression(mixedRuns, truthById, statsByCategory)
  assert.equal(mixedReport.passed, false)
  assert.equal(mixedReport.metrics.internalNullRate, 0.875)
  assert.ok(mixedReport.failures.some((msg) => /malformed internalReadiness/i.test(msg)))
})

test('fails internal null discipline on missing, invalid, duplicate, or extra internalReadiness entries', () => {
  const missingEntry = makePassingCohort().map((run) =>
    run.id === 'F08' ? { ...run, internalReadiness: [internalReadinessSummary()[0]] } : run,
  )
  const missingReport = evaluateRegression(missingEntry, truthById, statsByCategory)
  assert.equal(missingReport.passed, false)
  assert.equal(missingReport.metrics.internalNullRate, 0.9375)
  assert.ok(missingReport.failures.some((msg) => /internal null/i.test(msg)))

  const invalidLevel = makePassingCohort().map((run) => {
    if (run.id !== 'F12') return run
    const readiness = internalReadinessSummary().map((entry) =>
      entry.cause === 'Team/Founder Conflict' ? { ...entry, level: 1 as unknown as null } : entry,
    )
    return { ...run, internalReadiness: readiness }
  })
  const invalidReport = evaluateRegression(invalidLevel, truthById, statsByCategory)
  assert.equal(invalidReport.passed, false)
  assert.equal(invalidReport.metrics.internalNullRate, 0.9375)
  assert.ok(invalidReport.failures.some((msg) => /internal null/i.test(msg)))

  const duplicateEntry = makePassingCohort().map((run) => {
    if (run.id !== 'F15') return run
    const readiness = internalReadinessSummary()
    return { ...run, internalReadiness: [...readiness, { ...readiness[0] }] }
  })
  const dupReport = evaluateRegression(duplicateEntry, truthById, statsByCategory)
  assert.equal(dupReport.passed, false)
  assert.equal(dupReport.metrics.internalNullRate, 0.9375)
  assert.ok(dupReport.failures.some((msg) => /duplicate internalReadiness/i.test(msg)))
  assert.ok(dupReport.failures.some((msg) => /internal null/i.test(msg)))

  const extraEntry = makePassingCohort().map((run) => {
    if (run.id !== 'F18') return run
    const readiness = internalReadinessSummary()
    return {
      ...run,
      internalReadiness: [
        ...readiness,
        {
          cause: 'No Market Need' as unknown as InternalOnlyCause,
          status: 'unassessed_internal' as const,
          level: null,
          note: 'unexpected extra entry',
        },
      ],
    }
  })
  const extraReport = evaluateRegression(extraEntry, truthById, statsByCategory)
  assert.equal(extraReport.passed, false)
  assert.ok(
    extraReport.failures.some((msg) => /unexpected internalReadiness.*No Market Need/i.test(msg)),
  )
})

test('compares thresholds against unrounded raw metrics before rounding', () => {
  // 10001 runs * 2 internal causes = 20002 checks; 20001/20002 rounds to 1.0 at 4 decimals.
  const largeTruth: Record<string, RegressionTruth> = { ...truthById }
  const largeRuns: RegressionRun[] = makePassingCohort()
  for (let i = 0; i < 9993; i += 1) {
    const id = `EXTRA_${i}`
    largeTruth[id] = { id, category: 'saas', group: 'failure', verifiedShutdown: false }
    largeRuns.push({
      id,
      verdict: 'test',
      answers: fixtureAnswers,
      coveragePercent: 100,
      internalReadiness: internalReadinessSummary(),
    })
  }
  largeRuns[0] = {
    ...largeRuns[0],
    legacyInternalLevels: { 'Ran Out of Cash': 1 },
  }
  const nullRateReport = evaluateRegression(largeRuns, largeTruth, statsByCategory)
  assert.equal(nullRateReport.metrics.internalNullRate, 1)
  assert.equal(nullRateReport.passed, false)
  assert.ok(nullRateReport.failures.some((msg) => /internal null rate/i.test(msg)))

  // Coverage average: 79.99875 rounds to 80 at 2 decimals.
  const coverageRuns = makePassingCohort().map((run) =>
    run.id === 'F03' ? { ...run, coveragePercent: 79.99 } : { ...run, coveragePercent: 80 },
  )
  const coverageReport = evaluateRegression(coverageRuns, truthById, statsByCategory)
  assert.equal(coverageReport.metrics.avgPrebuildCoveragePct, 80)
  assert.equal(coverageReport.passed, false)
  assert.ok(coverageReport.failures.some((msg) => /coverage.*79\.99875/i.test(msg)))

  // Judge alignment average: 1.4966... (4.49 / 3) rounds to 1.5 at 2 decimals.
  const alignRuns = makePassingCohort().map((run) => {
    if (truthById[run.id].group !== 'active_control') return run
    return { ...run, judgeAlignment: run.id === 'C01' ? 1.49 : 1.5 }
  })
  const alignReport = evaluateRegression(alignRuns, truthById, statsByCategory)
  assert.equal(alignReport.metrics.avgActiveControlJudgeAlign, 1.5)
  assert.equal(alignReport.passed, false)
  assert.ok(alignReport.failures.some((msg) => /judge alignment.*1\.496/i.test(msg)))
})

test('fails when verified shutdown stops are below threshold', () => {
  const runs = makePassingCohort().map((run) =>
    run.id === 'F03' || run.id === 'F08' ? { ...run, verdict: 'narrow' as const } : run,
  )
  const report = evaluateRegression(runs, truthById, statsByCategory)
  assert.equal(report.passed, false)
  assert.equal(report.metrics.verifiedShutdownStops, 1)
  assert.equal(report.metrics.verifiedShutdownTotal, 4)
  assert.ok(report.failures.some((msg) => /verified shutdown/i.test(msg)))
})

test('fails when active control has a false stop', () => {
  const runs = makePassingCohort().map((run) =>
    run.id === 'C01' ? { ...run, verdict: 'stop' as const } : run,
  )
  const report = evaluateRegression(runs, truthById, statsByCategory)
  assert.equal(report.passed, false)
  assert.equal(report.metrics.activeControlFalseStops, 1)
  assert.equal(report.metrics.activeControlTotal, 3)
  assert.ok(report.failures.some((msg) => /active control false stop/i.test(msg)))
})

test('fails when active control judge alignment is low or missing', () => {
  const lowRuns = makePassingCohort().map((run) =>
    truthById[run.id].group === 'active_control' ? { ...run, judgeAlignment: 1.4 } : run,
  )
  const lowReport = evaluateRegression(lowRuns, truthById, statsByCategory)
  assert.equal(lowReport.passed, false)
  assert.equal(lowReport.metrics.avgActiveControlJudgeAlign, 1.4)
  assert.ok(lowReport.failures.some((msg) => /judge alignment/i.test(msg)))

  const missingRuns = makePassingCohort().map((run) =>
    truthById[run.id].group === 'active_control' ? { ...run, judgeAlignment: null } : run,
  )
  const missingReport = evaluateRegression(missingRuns, truthById, statsByCategory)
  assert.equal(missingReport.passed, false)
  assert.equal(missingReport.metrics.avgActiveControlJudgeAlign, null)
  assert.ok(missingReport.failures.some((msg) => /judge alignment/i.test(msg)))
  assert.ok(
    missingReport.failures.some((msg) => /missing judgeAlignment.*C03.*C01.*C02/i.test(msg)),
  )

  // Partial missing judgeAlignment must NOT pass via survivorship-biased averaging.
  const partialMissingRuns = makePassingCohort().map((run) => {
    if (run.id === 'C01') return { ...run, judgeAlignment: 2.0 }
    if (run.id === 'C02') return { ...run, judgeAlignment: 2.0 }
    if (run.id === 'C03') {
      const next = { ...run }
      delete next.judgeAlignment
      return next
    }
    return run
  })
  const partialReport = evaluateRegression(partialMissingRuns, truthById, statsByCategory)
  assert.equal(partialReport.passed, false)
  assert.equal(partialReport.metrics.avgActiveControlJudgeAlign, 2)
  assert.ok(partialReport.failures.some((msg) => /missing judgeAlignment.*C03/i.test(msg)))
})

test('synthetic v0.7 baseline fails with all expected failure messages', () => {
  const v07Runs: RegressionRun[] = REGRESSION_SLICE.map((id) => {
    const isControl = truthById[id].group === 'active_control'
    return {
      id,
      verdict: isControl ? 'test' : 'narrow',
      answers: {},
      coveragePercent: 10,
      legacyInternalLevels: {
        'Ran Out of Cash': 1,
        'Team/Founder Conflict': 0,
      },
      ...(isControl ? { judgeAlignment: 1.4 } : {}),
    }
  })

  const report = evaluateRegression(v07Runs, truthById, statsByCategory)
  assert.equal(report.passed, false)
  assert.deepEqual(report.metrics, {
    totalRuns: 8,
    avgPrebuildCoveragePct: 10,
    internalNullRate: 0,
    verifiedShutdownStops: 0,
    verifiedShutdownTotal: 4,
    activeControlFalseStops: 0,
    activeControlTotal: 3,
    avgActiveControlJudgeAlign: 1.4,
    statsUnavailableCount: 0,
  })
  assert.ok(report.failures.some((msg) => /coverage/i.test(msg)))
  assert.ok(report.failures.some((msg) => /internal null rate/i.test(msg)))
  assert.ok(
    report.failures.some((msg) =>
      /Run "F03".*non-null legacyInternalLevels.*Ran Out of Cash/i.test(msg),
    ),
  )
  assert.ok(report.failures.some((msg) => /verified shutdown/i.test(msg)))
  assert.ok(report.failures.some((msg) => /judge alignment/i.test(msg)))
})
