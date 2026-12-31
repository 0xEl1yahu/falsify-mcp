import test from 'node:test'
import assert from 'node:assert/strict'
import { CAUSES, INTERNAL_ONLY_CAUSES, PREBUILD_DIMENSIONS } from '../../src/domain/types.ts'
import type {
  CategoryBundle,
  CategoryStats,
  PrebuildAnswers,
  RiskAnswers,
} from '../../src/domain/types.ts'
import {
  riskFramework,
  riskIndex,
  opportunityPoints,
  requiredPrice,
} from '../../src/domain/scoring.ts'
import { research, assess, plan } from '../../src/domain/research.ts'
import {
  httpReader,
  readCategory,
  parseStats,
  clearCategoryCache,
} from '../../src/loot-drop/site.ts'

const origin = 'https://www.loot-drop.io'
const url = origin + '/deep-dive/energy'

const stats: CategoryStats = {
  url,
  failures: 100,
  sharesPercent: {
    Competition: 54,
    'No Market Need': 27,
    'Unit Economics': 9,
    'Ran Out of Cash': 10,
  },
  capital: '$1.2B',
  averageYears: '4.1',
}

const bundle: CategoryBundle = {
  stats,
  statsSource: 'json',
  staticSnapshotDate: '2026-02-12T20:46:44.988Z',
  liveCount: 106,
  freshnessGap: 6,
  smallSampleWarning: false,
  globalCanonicalTotal: 1747,
  globalBaseline: { Competition: { count: 901, sharePercent: 51.57 } },
  playbook: {
    redFlags: ['High CAC'],
    metricsToWatch: ['Gross margin'],
    keyTakeaways: ['Watch incumbents'],
  },
  relatedTypes: [{ slug: 'cleantech', reason: 'Adjacent capital profile' }],
  enrichmentWarnings: ['Dropped 1 non-canonical row from database-stats topCauses.'],
}

const allCauses = (level: 0 | 1 | 2): RiskAnswers =>
  Object.fromEntries(CAUSES.map((c) => [c, { level, evidence: 'Synthetic evidence' }]))

const allPrebuild = (level: 0 | 1 | 2): PrebuildAnswers =>
  Object.fromEntries(PREBUILD_DIMENSIONS.map((d) => [d, { level, evidence: 'Synthetic evidence' }]))

test('scoring: legacy riskIndex/riskFramework compat, opportunity points, and pricing', () => {
  assert.equal(Object.keys(riskFramework).length, CAUSES.length)
  assert.deepEqual(opportunityPoints({ market: 'high', scalability: 3, difficulty: 'hard' }), {
    market: 5,
    scalability: 3,
    ease: 2,
  })
  assert.deepEqual(opportunityPoints({ market: null, scalability: null, difficulty: null }), {
    market: null,
    scalability: null,
    ease: null,
  })
  for (const r of [0, 1, 2] as const) {
    assert.equal(riskIndex(allCauses(r), stats).weighted?.score, r * 50)
  }
  const partial = riskIndex({ Competition: { level: 2, evidence: 'fixture' } }, stats)
  assert.equal(partial.weighted?.score, null)
  assert.equal(partial.weighted?.coveragePercent, 54)
  assert.deepEqual(partial.weighted?.possibleRange, [54, 100])
  assert.equal(requiredPrice(100), 93.75)
})

test('workflow: research and assess emit prebuildFramework, bundle enrichments, and offline fallback', async () => {
  assert.deepEqual(
    plan({ idea: 'A solar marketplace', proposalName: 'Example', terms: ['Example', 'solar'] })
      .queries,
    ['solar'],
  )
  const input = { idea: 'A solar marketplace', category: 'Energy', terms: ['solar'] }

  // Bundle reader preserves enrichment metadata and keeps status 'ok' despite enrichmentWarnings.
  const enriched = await research(input, async () => bundle)
  assert.equal(enriched.status, 'ok')
  assert.equal(enriched.statsSource, 'json')
  assert.equal(enriched.liveCount, 106)
  assert.equal(enriched.freshnessGap, 6)
  assert.equal(enriched.smallSampleWarning, false)
  assert.equal(enriched.globalCanonicalTotal, 1747)
  assert.deepEqual(enriched.playbook?.redFlags, ['High CAC'])
  assert.deepEqual(enriched.relatedTypes, [
    { slug: 'cleantech', reason: 'Adjacent capital profile' },
  ])
  assert.equal(enriched.enrichmentWarnings.length, 1)
  assert.equal(enriched.priorities[0].dimension, 'Market Crowding & Differentiation')
  assert.equal(enriched.priorities[0].mappedCause, 'Competition')
  assert.equal(enriched.priorities[0].sharePercent, 54)
  assert.ok('prebuildFramework' in enriched)
  assert.equal('riskFramework' in enriched, false)
  assert.match(enriched.nextStep, /call score_assessment/i)

  // Bare CategoryReader still works with statsSource 'direct'.
  const direct = await research(input, async () => stats)
  assert.equal(direct.statsSource, 'direct')
  assert.equal(direct.playbook, null)

  // Offline failure sets status 'partial'.
  const offline = await research(input, async () => {
    throw Error('offline')
  })
  assert.equal(offline.status, 'partial')
  assert.equal(offline.stats, null)

  // Assess re-normalizes external weights (54 / 90 = 60%) and flags internal causes unassessed.
  const assessed = await assess(
    {
      category: 'Energy',
      answers: { 'Market Crowding & Differentiation': { level: 2, evidence: 'fixture' } },
    },
    async () => bundle,
  )
  assert.equal(assessed.risk.weighted?.excludedInternalWeightPercent, 10)
  assert.equal(assessed.risk.weighted?.coveragePercent, 60)
  assert.deepEqual(
    assessed.internalReadiness.map((e) => [e.cause, e.status, e.level]),
    INTERNAL_ONLY_CAUSES.map((cause) => [cause, 'unassessed_internal', null]),
  )

  const complete = await assess({ category: 'Energy', answers: allPrebuild(2) }, async () => bundle)
  assert.equal(complete.risk.weighted?.coveragePercent, 100)
  assert.equal(complete.risk.weighted?.score, 100)
})

test('site: category caching, redirect rejection, and host-excerpt fallback', async () => {
  clearCategoryCache()
  let calls = 0
  const get = httpReader(async (target) => {
    calls++
    assert.equal(String(target), url)
    return new Response(
      '<div>100 FAILURES</div><div>Competition 54%</div><div>No Market Need 27%</div><div>Unit Economics 9%</div><div>Ran Out of Cash 10%</div><div>$1.2B capital burned</div><div>4.1 yr avg lifespan</div>',
    )
  })
  assert.deepEqual(await readCategory('Energy', get, true), stats)
  assert.deepEqual(await readCategory('Energy', get, true), stats)
  assert.equal(calls, 1)

  await assert.rejects(httpReader(async () => new Response(''))('https://example.org'), /Loot Drop/)
  await assert.rejects(httpReader(async () => new Response('', { status: 302 }))(url), /302/)
  assert.throws(() => parseStats('error', url))

  const categoryEvidence = {
    url,
    excerpt:
      '100 FAILURES\nCompetition 54%\nNo Market Need 27%\nUnit Economics 9%\nRan Out of Cash 10%\n$1.2B capital burned\n4.1 yr avg lifespan',
  }
  const recovered = await research(
    { idea: 'Solar marketplace', category: 'Energy', categoryEvidence },
    async () => {
      throw Error('Unexpected HTTP request')
    },
  )
  assert.equal(recovered.statsSource, 'host-excerpt')
  assert.deepEqual(recovered.stats, stats)
})
