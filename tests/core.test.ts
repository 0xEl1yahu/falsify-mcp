import test from 'node:test'
import assert from 'node:assert/strict'
import { CAUSES } from '../src/types.ts'
import type { CategoryStats, RiskAnswers } from '../src/types.ts'
import { riskIndex, opportunityPoints, requiredPrice } from '../src/scoring.ts'
import { research, assess, plan } from '../src/research.ts'
import { httpReader, readCategory, parseStats, clearCategoryCache } from '../src/site.ts'

const origin = 'https://www.loot-drop.io'
const url = origin + '/deep-dive/energy'

const stats: CategoryStats = {
  url,
  failures: 100,
  sharesPercent: { Competition: 60, 'No Market Need': 30, 'Unit Economics': 10 },
  capital: null,
  averageYears: null,
}

const all = (level: 0 | 1 | 2): RiskAnswers =>
  Object.fromEntries(CAUSES.map((c) => [c, { level, evidence: 'Synthetic evidence' }]))

test('scoring: risk index, opportunity points, and pricing', () => {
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
  for (const r of [0, 1, 2] as const) assert.equal(riskIndex(all(r), stats).weighted?.score, r * 50)
  const partial = riskIndex({ Competition: { level: 2, evidence: 'fixture' } }, stats)
  assert.equal(partial.weighted?.score, null)
  assert.equal(partial.weighted?.coveragePercent, 60)
  assert.deepEqual(partial.weighted?.possibleRange, [60, 100])
  assert.equal(requiredPrice(100), 93.75)
})

test('workflow: research and assess handle proposal names and offline fallback', async () => {
  assert.deepEqual(
    plan({ idea: 'A solar marketplace', proposalName: 'Example', terms: ['Example', 'solar'] })
      .queries,
    ['solar'],
  )
  const input = { idea: 'A solar marketplace', category: 'Energy', terms: ['solar'] }
  const result = await research(input, async () => stats)
  assert.equal(result.statsSource, 'direct')
  assert.equal(result.priorities[0].cause, 'Competition')
  assert.match(result.nextStep, /call score_assessment/i)

  const offline = await research(input, async () => {
    throw Error('offline')
  })
  assert.equal(offline.status, 'partial')
  assert.equal(offline.stats, null)

  const assessed = await assess(
    { category: 'Energy', answers: { Competition: { level: 2, evidence: 'fixture' } } },
    async () => stats,
  )
  assert.equal(assessed.risk.weighted?.coveragePercent, 60)
})

test('site: category caching, redirect rejection, and host-excerpt fallback', async () => {
  clearCategoryCache()
  let calls = 0
  const get = httpReader(async (target) => {
    calls++
    assert.equal(String(target), url)
    return new Response(
      '<div>100 FAILURES</div><div>Competition 60%</div><div>No Market Need 30%</div><div>Unit Economics 10%</div>',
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
    excerpt: '100 FAILURES\nCompetition 60%\nNo Market Need 30%\nUnit Economics 10%',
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
