import test from 'node:test'
import assert from 'node:assert/strict'
import { internalReadinessSummary } from '../../src/domain/prebuild-scoring.ts'
import type { CategoryStats, PrebuildAnswers } from '../../src/domain/types.ts'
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
    internalNullRate: 1,
    verifiedShutdownStops: 0,
    verifiedShutdownTotal: 0,
    activeControlFalseStops: 0,
    activeControlTotal: 0,
    avgActiveControlJudgeAlign: null,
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
  })
})

test('fails when average prebuild coverage is below threshold', () => {
  const runs = makePassingCohort().map((run) => ({ ...run, coveragePercent: 75 }))
  const report = evaluateRegression(runs, truthById, statsByCategory)
  assert.equal(report.passed, false)
  assert.equal(report.metrics.avgPrebuildCoveragePct, 75)
  assert.ok(report.failures.some((msg) => /coverage/i.test(msg)))
})

test('falls back to 0 coverage when neither coveragePercent nor weighted coverage is available', () => {
  const runs = makePassingCohort().map((run) => {
    const next = { ...run }
    delete next.coveragePercent
    return next
  })
  const report = evaluateRegression(runs, truthById, statsByCategory)
  assert.equal(report.passed, false)
  assert.equal(report.metrics.avgPrebuildCoveragePct, 0)
  assert.ok(report.failures.some((msg) => /coverage/i.test(msg)))
})

test('fails internal null discipline on non-null legacyInternalLevels', () => {
  const runs = makePassingCohort().map((run) =>
    run.id === 'F03' ? { ...run, legacyInternalLevels: { 'Ran Out of Cash': 2 } } : run,
  )
  const report = evaluateRegression(runs, truthById, statsByCategory)
  assert.equal(report.passed, false)
  assert.equal(report.metrics.internalNullRate, 0.9375)
  assert.ok(report.failures.some((msg) => /internal null/i.test(msg)))
})

test('fails internal null discipline on missing or invalid internalReadiness entries', () => {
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
  })
  assert.equal(report.failures.length, 4)
  assert.ok(report.failures.some((msg) => /coverage/i.test(msg)))
  assert.ok(report.failures.some((msg) => /internal null/i.test(msg)))
  assert.ok(report.failures.some((msg) => /verified shutdown/i.test(msg)))
  assert.ok(report.failures.some((msg) => /judge alignment/i.test(msg)))
})
