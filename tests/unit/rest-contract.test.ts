import assert from 'node:assert/strict'
import test from 'node:test'
import { prebuildFramework } from '../../src/domain/prebuild-scoring.ts'
import { assessmentSchema, researchSchema } from '../../src/domain/schemas.ts'
import { PREBUILD_DIMENSIONS } from '../../src/domain/types.ts'
import {
  InputError,
  REST_NEXT_STEP,
  dimensionIds,
  researchPlan,
  restAssessmentSchema,
  restFramework,
} from '../../src/rest/contract.ts'
import type { CategoryBundle } from '../../src/domain/types.ts'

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

test('plan guides a REST caller offline', async () => {
  const result = await researchPlan({
    idea: 'Detect flaky tests in CI before release',
    kind: 'feature',
    terms: ['flaky tests', 'CI retries'],
  })
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.queries, ['flaky tests', 'ci retries'])
  assert.equal(result.priorities.length, 5)
  assert.deepEqual(
    result.priorities.map((p) => p.sharePercent),
    [null, null, null, null, null],
  )
  assert.ok(result.priorities.every((p) => p.dimension in restFramework))
  assert.deepEqual(result.prebuildFramework, restFramework)
  assert.equal(result.nextStep, REST_NEXT_STEP)
  assert.equal('method' in result, false)
  assert.equal(result.stats, null)

  await assert.rejects(
    () => researchPlan({ idea: '   ' }),
    (err: unknown) => {
      assert(err instanceof InputError)
      assert.equal(err.issues[0]?.path, 'idea')
      return true
    },
  )
})

test('invalid category stops before retrieval', async () => {
  let calls = 0
  const countingReader = async () => {
    calls += 1
    throw new Error('should not be called')
  }

  for (const bad of [
    { idea: 'Acme helps teams ship', proposalName: 'Acme', category: 'Acme Tools' },
    { idea: 'Acme', proposalName: 'Acme' },
    { idea: 'Detect flaky tests', category: '!!!' },
    {
      idea: 'Detect flaky tests',
      categoryEvidence: {
        url: 'https://www.loot-drop.io/deep-dive/developer-tools',
        excerpt: '100 failures\nCompetition 40%',
      },
    },
    {
      idea: 'Detect flaky tests',
      category: 'Developer Tools',
      categoryEvidence: {
        url: 'https://www.loot-drop.io/deep-dive/wrong-slug',
        excerpt: '100 failures\nCompetition 40%',
      },
    },
  ]) {
    await assert.rejects(() => researchPlan(bad, countingReader), InputError)
  }
  assert.equal(calls, 0)

  const partial = await researchPlan(
    {
      idea: 'Detect flaky tests',
      category: 'Developer Tools',
      categoryEvidence: {
        url: 'https://www.loot-drop.io/deep-dive/developer-tools',
        excerpt: 'not valid percentage data',
      },
    },
    countingReader,
  )
  assert.equal(calls, 0)
  assert.equal(partial.status, 'partial')
  assert.equal(partial.stats, null)
  assert.ok(partial.warnings.length > 0)
})

test('partial guidance stays usable', async () => {
  const sentinel = 'RAW_UPSTREAM_SENTINEL_XYZ'
  const failed = await researchPlan(
    { idea: 'Detect flaky tests', category: 'Developer Tools' },
    async () => {
      throw new Error(sentinel)
    },
  )
  assert.equal(failed.status, 'partial')
  assert.equal(failed.priorities.length, 5)
  assert.equal(JSON.stringify(failed).includes(sentinel), false)
  assert.ok(failed.warnings.length > 0)

  const makeBundle = (failures: number): CategoryBundle => ({
    stats: {
      url: 'https://www.loot-drop.io/deep-dive/developer-tools',
      failures,
      sharesPercent: {
        Competition: 40,
        'No Market Need': 20,
        'Unit Economics': 20,
        'Ran Out of Cash': 20,
      },
      capital: null,
      averageYears: null,
    },
    statsSource: 'json',
    staticSnapshotDate: '2026-11-01',
    liveCount: failures + 5,
    freshnessGap: 5,
    smallSampleWarning: failures < 40,
    globalCanonicalTotal: 1000,
    globalBaseline: null,
    playbook: null,
    relatedTypes: [],
    enrichmentWarnings: ['Enrichment timeout on optional endpoint'],
  })

  const small = await researchPlan(
    { idea: 'Detect flaky tests', category: 'Developer Tools' },
    async () => makeBundle(39),
  )
  assert.equal(small.status, 'ok')
  assert.equal(small.smallSampleWarning, true)
  assert.equal(small.freshnessGap, 5)
  assert.equal(small.priorities[0]?.dimension, 'market_crowding')
  assert.equal(small.priorities[1]?.dimension, 'buyer_pain')
  assert.equal(small.priorities[4]?.sharePercent, null)
  assert.ok(small.enrichmentWarnings.length > 0)

  const large = await researchPlan(
    { idea: 'Detect flaky tests', category: 'Developer Tools' },
    async () => makeBundle(40),
  )
  assert.equal(large.smallSampleWarning, false)
})
