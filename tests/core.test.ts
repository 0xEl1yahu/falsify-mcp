import test from 'node:test'
import assert from 'node:assert/strict'
import { CAUSES } from '../src/types.ts'
import type { CategoryStats, RiskAnswers } from '../src/types.ts'
import { riskIndex, opportunityPoints, requiredPrice } from '../src/scoring.ts'
import { research, assess, plan } from '../src/research.ts'
import { httpReader, readCategory, parseStats } from '../src/site.ts'

const origin = 'https://www.loot-drop.io'
const url = origin + '/deep-dive/energy'

const stats: CategoryStats = {
  url: origin + '/deep-dive/energy',
  failures: 100,
  sharesPercent: { Competition: 60, 'No Market Need': 30, 'Unit Economics': 10 },
  capital: null,
  averageYears: null,
}

const all = (level: 0 | 1 | 2): RiskAnswers =>
  Object.fromEntries(
    CAUSES.map((c) => [c, { level, evidence: 'Synthetic evidence for test only' }]),
  )

test('optional opportunity points preserve missing ratings', () => {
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
})

test('risk index extremes, mixed, missing, rounded shares and pricing', () => {
  for (const r of [0, 1, 2] as const) assert.equal(riskIndex(all(r), stats).weighted?.score, r * 50)
  const mixed = all(0)
  mixed.Competition = { level: 2, evidence: 'fixture' }
  assert.equal(riskIndex(mixed, stats).weighted?.score, 60)
  const partial = riskIndex({ Competition: { level: 2, evidence: 'fixture' } }, stats)
  assert.equal(partial.weighted?.score, null)
  assert.equal(partial.weighted?.coveragePercent, 60)
  assert.deepEqual(partial.weighted?.possibleRange, [60, 100])
  assert.deepEqual(riskIndex({}, stats).weighted?.possibleRange, [0, 100])
  assert.equal(riskIndex(all(0), { ...stats, sharesPercent: { Competition: 20 } }).weighted, null)
  assert.equal(
    riskIndex(all(1), {
      ...stats,
      sharesPercent: { Competition: 60.1, 'No Market Need': 30, 'Unit Economics': 10 },
    }).weighted?.score,
    50,
  )
  assert.equal(requiredPrice(100), 93.75)
})

test('proposal name and unknown evidence kept separate', async () => {
  assert.deepEqual(
    plan({
      idea: 'A solar marketplace',
      proposalName: 'Example',
      terms: ['Example', 'solar', 'solar'],
    }).queries,
    ['solar'],
  )
  assert.throws(() => plan({ idea: 'Example', proposalName: 'Example' }))
  const input = {
    idea: 'A solar marketplace',
    proposalName: 'Example',
    terms: ['solar'],
    category: 'Energy',
  }
  const result = await research(input, async (category) => {
    assert.equal(category, 'Energy')
    return stats
  })
  assert.equal(result.statsSource, 'direct')
  assert.deepEqual(
    result.priorities.map((p) => p.sharePercent),
    [60, 30, 10, null, null, null, null],
  )
  assert.equal(result.priorities[0].cause, 'Competition')
  assert.ok(!('opportunities' in result))
  const offline = await research(input, async () => {
    throw Error('offline')
  })
  assert.equal(offline.status, 'partial')
  assert.equal(offline.stats, null)
  assert.equal(offline.categoryUrl, stats.url)
  assert.deepEqual(offline.warnings, ['offline'])
  assert.ok(offline.priorities.every((p) => p.sharePercent === null))
  const assessed = await assess(
    { category: 'Energy', answers: { Competition: { level: 2, evidence: 'fixture' } } },
    async () => stats,
  )
  assert.equal(assessed.risk.weighted?.coveragePercent, 60)
  assert.equal(
    (
      await assess({ category: 'Energy', answers: {} }, async () => {
        throw Error('offline')
      })
    ).risk.weighted,
    null,
  )
})

test('category-only retrieval, public statistics and redirect rejection', async () => {
  const get = httpReader(async (target) => {
    assert.equal(String(target), url)
    return new Response(
      '<div>100 FAILURES</div><span>Competition</span><div>60%</div><div>No Market Need 30%</div><p>Unit Economics 10%</p>',
    )
  })
  assert.deepEqual(await readCategory('Energy', get), stats)
  await assert.rejects(
    httpReader(async () => new Response(''))('https://example.org'),
    /Only Loot Drop/,
  )
  assert.throws(() => parseStats('error', url))
  await assert.rejects(
    httpReader(
      async () => new Response('', { status: 302, headers: { location: 'https://example.org' } }),
    )(url),
    /302/,
  )
})

test('DNS errors identify the host and distinguish disabled networking', async (t) => {
  const offline = async () => {
    throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })
  }
  const get = httpReader(offline)
  t.mock.property(process, 'env', { ...process.env, CODEX_SANDBOX_NETWORK_DISABLED: '1' })
  await assert.rejects(get(origin + '/rebuilds'), /ENOTFOUND.*network access is disabled/)
  process.env.CODEX_SANDBOX_NETWORK_DISABLED = '0'
  await assert.rejects(get(origin + '/rebuilds'), (error) => {
    assert.ok(error instanceof Error)
    assert.ok(error.message.includes(new URL(origin).hostname))
    assert.match(error.message, /ENOTFOUND.*DNS/)
    assert.doesNotMatch(error.message, /disabled/)
    return true
  })
})

test('host category excerpt works offline and rejects mismatched or incomplete data', async () => {
  const offline = async () => {
    throw Error('Unexpected HTTP request')
  }
  const categoryEvidence = {
    url,
    excerpt: '100 FAILURES\nCompetition 60%\nNo Market Need 30%\nUnit Economics 10%',
  }
  const input = { idea: 'Solar marketplace', category: 'Energy', categoryEvidence }
  const result = await research(input, offline)
  assert.deepEqual(result.stats, stats)
  assert.equal(result.statsSource, 'host-excerpt')
  const assessment = await assess(
    { ...input, answers: { Competition: { level: 2, evidence: 'fixture' } } },
    offline,
  )
  assert.equal(assessment.risk.weighted?.coveragePercent, 60)
  await assert.rejects(research({ ...input, category: 'Other' }, offline), /URL must match/)
  await assert.rejects(research({ ...input, category: undefined }, offline), /matching category/)
  for (const excerpt of [
    '100 failures\nCompetition 30%',
    categoryEvidence.excerpt + '\nCompetition 60%',
    'missing',
  ]) {
    const invalid = await research({ ...input, categoryEvidence: { url, excerpt } }, offline)
    assert.equal(invalid.status, 'partial')
    assert.equal(invalid.stats, null)
    assert.equal(invalid.priorities.length, 7)
  }
})
