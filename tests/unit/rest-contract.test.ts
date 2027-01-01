import assert from 'node:assert/strict'
import test from 'node:test'
import { prebuildFramework } from '../../src/domain/prebuild-scoring.ts'
import { assessmentSchema, researchSchema } from '../../src/domain/schemas.ts'
import { PREBUILD_DIMENSIONS } from '../../src/domain/types.ts'
import { dimensionIds, restAssessmentSchema, restFramework } from '../../src/rest/contract.ts'

test('framework maps each ID to one rubric', () => {
  assert.deepEqual(Object.keys(restFramework), [
    'market_crowding',
    'buyer_pain',
    'unit_economics',
    'feasibility',
    'regulatory',
  ])
  const labels = Object.values(restFramework).map((entry) => entry.label)
  assert.deepEqual(labels, PREBUILD_DIMENSIONS)
  for (const label of PREBUILD_DIMENSIONS) {
    const id = dimensionIds[label]
    assert.deepEqual(restFramework[id], { label, ...prebuildFramework[label] })
  }
})

test('MCP input survives extraction', () => {
  const parsed = researchSchema.parse({
    idea: '  Detect flaky tests  ',
    terms: ['  flaky  ', 'ci', 'retries', 'builds'],
  })
  assert.equal(parsed.idea, 'Detect flaky tests')
  assert.deepEqual(parsed.terms, ['flaky', 'ci', 'retries', 'builds'])
  assert.equal(
    researchSchema.safeParse({ idea: 'x', terms: ['1', '2', '3', '4', '5'] }).success,
    false,
  )
  assert.equal(researchSchema.safeParse({ idea: 'x', extra: true }).success, false)

  const mcpAssessment = assessmentSchema.safeParse({
    answers: {
      'Market Crowding & Differentiation': { level: 1, evidence: 'Two rivals.' },
    },
  })
  assert.equal(mcpAssessment.success, true)
  assert.equal(
    assessmentSchema.safeParse({
      answers: {
        market_crowding: { level: 1, evidence: 'Two rivals.' },
      },
    }).success,
    false,
  )
})

test('REST accepts only public IDs', () => {
  assert.equal(restAssessmentSchema.safeParse({ answers: {} }).success, true)
  assert.equal(
    restAssessmentSchema.safeParse({
      answers: {
        market_crowding: { level: 0, evidence: 'Underserved niche.' },
      },
      opportunity: {
        market: { value: null, evidence: 'No report yet.' },
        scalability: { value: null, evidence: 'Unknown.' },
        difficulty: { value: null, evidence: 'Unknown.' },
      },
    }).success,
    true,
  )
  assert.equal(
    restAssessmentSchema.safeParse({
      answers: {
        'Market Crowding & Differentiation': { level: 1, evidence: 'Two rivals.' },
      },
    }).success,
    false,
  )
  assert.equal(
    restAssessmentSchema.safeParse({
      answers: {
        buyer_pain: { level: 3, evidence: 'Out of range.' },
      },
    }).success,
    false,
  )
  assert.equal(
    restAssessmentSchema.safeParse({
      answers: {
        buyer_pain: { level: 1, evidence: '   ' },
      },
    }).success,
    false,
  )
  assert.equal(
    restAssessmentSchema.safeParse({
      answers: {
        'Ran Out of Cash': { level: 1, evidence: 'Internal cause.' },
      },
    }).success,
    false,
  )
  assert.equal(restAssessmentSchema.safeParse({ answers: {}, extra: 1 }).success, false)
})
