import test from 'node:test'
import assert from 'node:assert/strict'
import {
  INTERNAL_ONLY_CAUSES,
  PREBUILD_DIMENSIONS,
  PREBUILD_TO_CAUSE,
} from '../../src/domain/types.ts'
import type { CategoryStats, PrebuildAnswers } from '../../src/domain/types.ts'
import {
  internalReadinessSummary,
  prebuildFramework,
  prebuildRiskIndex,
} from '../../src/domain/prebuild-scoring.ts'

const url = 'https://www.loot-drop.io/deep-dive/saas'

const fullStats: CategoryStats = {
  url,
  failures: 250,
  sharesPercent: {
    'No Market Need': 24,
    'Ran Out of Cash': 25,
    'Team/Founder Conflict': 15,
    Competition: 12,
    'Unit Economics': 12,
    'Product/Tech Failure': 6,
    'Legal/Regulatory': 6,
  },
  capital: null,
  averageYears: null,
}

const all = (level: 0 | 1 | 2): PrebuildAnswers =>
  Object.fromEntries(PREBUILD_DIMENSIONS.map((d) => [d, { level, evidence: 'Synthetic evidence' }]))

test('prebuildFramework exposes all 5 dimensions with mapped causes and 0/1/2 rubrics', () => {
  assert.deepEqual(Object.keys(prebuildFramework), [...PREBUILD_DIMENSIONS])
  for (const dimension of PREBUILD_DIMENSIONS) {
    const spec = prebuildFramework[dimension]
    assert.equal(spec.cause, PREBUILD_TO_CAUSE[dimension])
    assert.ok(spec.question.length > 0)
    assert.equal(spec.levels.length, 3)
    assert.ok(spec.levels.every((l) => l.length > 0))
  }
})

test('prebuildRiskIndex: all 5 dimensions at 0, 1, 2 produce exact 0, 50, 100', () => {
  for (const level of [0, 1, 2] as const) {
    const expected = level * 50
    const result = prebuildRiskIndex(all(level), fullStats)
    assert.equal(result.reason, null)
    assert.equal(result.answeredDimensions, 5)
    assert.equal(result.maxDimensions, 5)
    assert.equal(result.unweightedScore, expected)
    assert.equal(result.weighted?.score, expected)
    assert.equal(result.weighted?.coveragePercent, 100)
    assert.deepEqual(result.weighted?.possibleRange, [expected, expected])
    assert.equal(result.weighted?.source, url)
    assert.equal(result.weighted?.historicalFailures, 250)
  }
})

test('prebuildRiskIndex: re-normalizes external weights excluding internal-only causes', () => {
  const result = prebuildRiskIndex(all(1), fullStats)
  assert.ok(result.weighted)
  assert.equal(result.weighted.excludedInternalWeightPercent, 40)
  assert.equal(result.weighted.reportedExternalPercentTotal, 60)
  assert.deepEqual(result.weighted.omittedDimensions, [])

  const weightSum = Object.values(result.weighted.weights).reduce((sum, w) => sum + w, 0)
  assert.ok(Math.abs(weightSum - 1) < 1e-12)
  assert.equal(result.weighted.weights['Buyer Pain & Switching Urgency'], 24 / 60)
  assert.equal(result.weighted.weights['Market Crowding & Differentiation'], 12 / 60)
  assert.equal(result.weighted.weights['Structural Unit Economics'], 12 / 60)
  assert.equal(result.weighted.weights['Technical & Distribution Feasibility'], 6 / 60)
  assert.equal(result.weighted.weights['Legal & Regulatory Exposure'], 6 / 60)

  const withOmitted: CategoryStats = {
    url,
    failures: 100,
    sharesPercent: {
      'No Market Need': 30,
      Competition: 30,
      'Ran Out of Cash': 40,
    },
    capital: null,
    averageYears: null,
  }
  const omittedResult = prebuildRiskIndex(all(1), withOmitted)
  assert.ok(omittedResult.weighted)
  assert.equal(omittedResult.weighted.excludedInternalWeightPercent, 40)
  assert.equal(omittedResult.weighted.reportedExternalPercentTotal, 60)
  assert.deepEqual(omittedResult.weighted.omittedDimensions, [
    'Structural Unit Economics',
    'Technical & Distribution Feasibility',
    'Legal & Regulatory Exposure',
  ])
})

test('prebuildRiskIndex: partial 3-of-5 answers report coverage, range, null weighted score, and unweightedScore', () => {
  const partial: PrebuildAnswers = {
    'Market Crowding & Differentiation': { level: 2, evidence: 'crowded' }, // weight 0.2, contribution 0.2
    'Buyer Pain & Switching Urgency': { level: 1, evidence: 'mixed' }, // weight 0.4, contribution 0.2
    'Structural Unit Economics': { level: 0, evidence: 'strong margins' }, // weight 0.2, contribution 0.0
  }
  // covered = 0.8 (80%), lower = 0.4 (40%), upper = 0.4 + 0.2 = 0.6 (60%)
  // unweighted = (100 + 50 + 0) / 3 = 50
  const result = prebuildRiskIndex(partial, fullStats)
  assert.equal(result.reason, null)
  assert.equal(result.answeredDimensions, 3)
  assert.equal(result.maxDimensions, 5)
  assert.equal(result.unweightedScore, 50)
  assert.ok(result.weighted)
  assert.equal(result.weighted.score, null)
  assert.equal(result.weighted.coveragePercent, 80)
  assert.deepEqual(result.weighted.possibleRange, [40, 60])

  const empty = prebuildRiskIndex({}, fullStats)
  assert.equal(empty.answeredDimensions, 0)
  assert.equal(empty.unweightedScore, null)
  assert.equal(empty.weighted?.score, null)
  assert.equal(empty.weighted?.coveragePercent, 0)
  assert.deepEqual(empty.weighted?.possibleRange, [0, 100])
})

test('prebuildRiskIndex: handles null stats, empty sharesPercent, and internal-only sharesPercent', () => {
  const answers: PrebuildAnswers = {
    'Market Crowding & Differentiation': { level: 2, evidence: 'incumbents' },
    'Buyer Pain & Switching Urgency': { level: 1, evidence: 'moderate' },
  }

  const nullStats = prebuildRiskIndex(answers, null)
  assert.equal(nullStats.weighted, null)
  assert.ok(nullStats.reason)
  assert.equal(nullStats.unweightedScore, 75)
  assert.equal(nullStats.answeredDimensions, 2)
  assert.equal(nullStats.vector.length, 5)
  assert.equal(nullStats.vector[0].evidence, 'incumbents')

  const emptyShares: CategoryStats = {
    url,
    failures: 100,
    sharesPercent: {},
    capital: null,
    averageYears: null,
  }
  const emptyResult = prebuildRiskIndex(answers, emptyShares)
  assert.equal(emptyResult.weighted, null)
  assert.ok(emptyResult.reason)
  assert.equal(emptyResult.unweightedScore, 75)
  assert.deepEqual(emptyResult.vector, nullStats.vector)

  const internalOnlyShares: CategoryStats = {
    url,
    failures: 100,
    sharesPercent: { 'Ran Out of Cash': 70, 'Team/Founder Conflict': 30 },
    capital: null,
    averageYears: null,
  }
  const internalOnlyResult = prebuildRiskIndex(answers, internalOnlyShares)
  assert.equal(internalOnlyResult.weighted, null)
  assert.equal(
    internalOnlyResult.reason,
    'Category has no externally verifiable failure shares to weight.',
  )
  assert.equal(internalOnlyResult.unweightedScore, 75)
  assert.deepEqual(internalOnlyResult.vector, nullStats.vector)
})

test('internalReadinessSummary always returns both internal-only causes as unassessed_internal', () => {
  const summary = internalReadinessSummary()
  assert.deepEqual(
    summary.map((entry) => entry.cause),
    [...INTERNAL_ONLY_CAUSES],
  )
  for (const entry of summary) {
    assert.equal(entry.status, 'unassessed_internal')
    assert.equal(entry.level, null)
    assert.ok(entry.note.length > 0)
    assert.match(entry.note, /internal/i)
    assert.match(entry.note, /excluded/i)
  }
})

test('prebuildRiskIndex: caps coveragePercent below 100 when score is null', () => {
  const tinyUnanswered: CategoryStats = {
    url,
    failures: 100,
    sharesPercent: {
      Competition: 0.001,
      'No Market Need': 99.999,
    },
    capital: null,
    averageYears: null,
  }
  const partial = prebuildRiskIndex(
    {
      'Buyer Pain & Switching Urgency': { level: 1, evidence: 'Measured spend.' },
    },
    tinyUnanswered,
  )
  assert.ok(partial.weighted)
  assert.equal(partial.weighted.score, null)
  assert.ok(partial.weighted.coveragePercent <= 99.99)
  assert.equal(partial.weighted.coveragePercent, 99.99)

  const complete = prebuildRiskIndex(
    {
      'Buyer Pain & Switching Urgency': { level: 1, evidence: 'Measured spend.' },
      'Market Crowding & Differentiation': { level: 0, evidence: 'Clear niche.' },
    },
    tinyUnanswered,
  )
  assert.ok(complete.weighted)
  assert.notEqual(complete.weighted.score, null)
  assert.equal(complete.weighted.coveragePercent, 100)
})

test('prebuildRiskIndex: normalizes reportedExternalPercentTotal on totalAll base when totalAll !== 100', () => {
  const offHundred: CategoryStats = {
    url,
    failures: 100,
    sharesPercent: {
      'No Market Need': 40,
      Competition: 20,
      'Ran Out of Cash': 39.5,
    },
    capital: null,
    averageYears: null,
  }
  const result = prebuildRiskIndex(all(1), offHundred)
  assert.ok(result.weighted)
  // totalAll = 99.5, external = 60, internal = 39.5
  assert.equal(result.weighted.reportedExternalPercentTotal, 60.3)
  assert.equal(result.weighted.excludedInternalWeightPercent, 39.7)
  assert.equal(
    Math.round(
      (result.weighted.reportedExternalPercentTotal +
        result.weighted.excludedInternalWeightPercent) *
        100,
    ) / 100,
    100,
  )
})
