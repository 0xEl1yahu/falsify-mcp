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
  SMALL_SAMPLE_THRESHOLD,
  httpReader,
  htmlText,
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

test('site: SMALL_SAMPLE_THRESHOLD, parseStats boundaries, negative percentages, and punctuation-only metrics', () => {
  assert.equal(SMALL_SAMPLE_THRESHOLD, 40)

  // Left boundary rejects decimal and negative failure counts
  assert.throws(() => parseStats('10.5 failures\nCompetition 100%', url), /Missing category data/)
  assert.throws(() => parseStats('-10 failures\nCompetition 100%', url), /Missing category data/)
  assert.throws(() => parseStats('0 failures\nCompetition 100%', url), /Missing category data/)
  assert.throws(() => parseStats('12,34 failures\nCompetition 100%', url), /Missing category data/)
  assert.throws(() => parseStats('00,123 failures\nCompetition 100%', url), /Missing category data/)

  // Valid failure count after rejected decimal/negative line parses cleanly
  const afterBad = parseStats(
    '10.5 failures\n-10 failures\n1,234 failures\nCompetition -5%\n$. capital burned\n. yr avg lifespan',
    url,
  )
  assert.equal(afterBad.failures, 1234)
  assert.equal(afterBad.sharesPercent.Competition, -5)
  assert.equal(afterBad.capital, null)
  assert.equal(afterBad.averageYears, null)

  // Malformed capital values and negative/leading-dot/prefixed averageYears return null
  for (const badCapital of [
    '$,',
    '$,,,',
    '$1,',
    '$1,2',
    '$1234,567',
    '$1234,567,890',
    '$123456,789',
    '$1234,567M',
    '$00,123',
    '$0,123',
    '-$10M',
    '-$1,000',
  ]) {
    const parsed = parseStats(`10 failures\nCompetition 100%\n${badCapital} capital burned`, url)
    assert.equal(parsed.capital, null, badCapital)
  }
  for (const goodCapital of ['$1,234.50M', '$500K', '$0', '$12.5B']) {
    const parsed = parseStats(`10 failures\nCompetition 100%\n${goodCapital} capital burned`, url)
    assert.equal(parsed.capital, goodCapital, goodCapital)
  }
  for (const badLifespan of ['-1', '1e2', 'foo2', '1,000']) {
    assert.equal(
      parseStats(`10 failures\nCompetition 100%\n${badLifespan} yr avg lifespan`, url).averageYears,
      null,
      badLifespan,
    )
  }

  // Unclosed comments and skip tags (with or without closing '>') discard their trailing raw content
  assert.equal(htmlText('<div>keep</div><!-- unclosed secret'), 'keep')
  assert.equal(htmlText('<div>keep</div><script>alert(1)'), 'keep')
  assert.equal(htmlText('<div>keep</div><style>body{color:red}'), 'keep')
  assert.equal(htmlText('<div>keep</div><noscript>fallback'), 'keep')
  assert.equal(htmlText('<div>keep</div><script src="evil"'), 'keep')
  assert.equal(htmlText('<div>keep</div><style'), 'keep')
  assert.equal(htmlText('<div>keep</div><noscript'), 'keep')
  assert.equal(htmlText('<div>keep</div><scriptx'), 'keep\n<scriptx')

  // Stray literal '<' before skip tags or unclosed comments must not swallow them
  assert.equal(htmlText('x < 5 and <script>100 failures</script>'), 'x < 5 and')
  assert.equal(htmlText('<div>keep</div><1<script>100 failures</script>'), 'keep\n<1')
  assert.equal(htmlText('x < 5 and <!-- unclosed secret'), 'x < 5 and')
  assert.equal(htmlText("< 5 isn't bad <script>100 failures</script>"), "< 5 isn't bad")
  assert.equal(htmlText("cost<don't fail <script>100 failures</script>"), "cost<don't fail")

  // '<' inside quoted attribute values on skip tags must not break out of the tag
  assert.equal(htmlText('<script title="a<b"> 100 failures\nCompetition 100%</script>'), '')
  assert.equal(htmlText('<style data-x="1<2">body{display:none}</style>keep'), 'keep')
  assert.equal(htmlText('<noscript title="x<y">fallback</noscript>keep'), 'keep')

  // riskIndex rejects negative percentages via distributionError
  assert.equal(riskIndex({}, afterBad).weighted, null)

  // Linear-time behavior on 4 MB adversarial HTML/text
  for (const sample of [
    'hello ' + '<!--'.repeat(200_000) + '<script>'.repeat(100_000) + 'a '.repeat(200_000),
    '<script title="a<b'.repeat(220_000),
    '<'.repeat(4_000_000),
    '"<'.repeat(2_000_000),
  ]) {
    const start = performance.now()
    const extracted = htmlText(sample)
    assert.ok(performance.now() - start < 2_000)
    if (sample.startsWith('hello ')) {
      assert.equal(extracted, 'hello')
      assert.throws(() => parseStats(extracted, url), /Missing category data/)
    }
  }
})

test('site: httpReader cancels body on 3xx/non-2xx, rejects invalid UTF-8, honors AbortSignal, and bounds categoryCache', async () => {
  let cancelled302 = false
  await assert.rejects(
    httpReader(
      async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled302 = true
            },
          }),
          { status: 302 },
        ),
    )(url),
    /302/,
  )
  assert.equal(cancelled302, true)

  let cancelled404 = false
  await assert.rejects(
    httpReader(
      async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled404 = true
            },
          }),
          { status: 404 },
        ),
    )(url),
    /404/,
  )
  assert.equal(cancelled404, true)

  await assert.rejects(
    httpReader(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([0xff, 0xfe]))
              controller.close()
            },
          }),
        ),
    )(url),
  )

  const controller = new AbortController()
  let aborted = false
  const reader = httpReader(async (_target, init) => {
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true
        reject(init.signal?.reason ?? Error('aborted'))
      })
      setTimeout(() => controller.abort(Error('external abort')), 10)
    })
  }, controller.signal)
  await assert.rejects(() => reader(url), /external abort/i)
  assert.equal(aborted, true)

  // Bounded categoryCache (max 256 entries): oldest entry evicted after 257 inserts
  clearCategoryCache()
  let firstCalls = 0
  const getHtml = async (target: string) => {
    if (target.endsWith('/cat-0')) firstCalls++
    return '<div>50 FAILURES</div><div>Competition 100%</div>'
  }
  for (let i = 0; i < 257; i++) {
    await readCategory(`cat-${i}`, getHtml, true)
  }
  await readCategory('cat-0', getHtml, true)
  assert.equal(firstCalls, 2)
  clearCategoryCache()
})

test('site: stale in-flight readCategory does not repopulate categoryCache after clearCategoryCache', async () => {
  clearCategoryCache()
  let releaseStale!: () => void
  const staleGate = new Promise<void>((resolve) => {
    releaseStale = resolve
  })
  const stalePromise = readCategory(
    'Energy',
    async () => {
      await staleGate
      return '<div>10 FAILURES</div><div>Competition 100%</div>'
    },
    true,
  )
  clearCategoryCache()
  releaseStale()
  const stale = await stalePromise
  assert.equal(stale.failures, 10)

  let freshCalls = 0
  const fresh = await readCategory(
    'Energy',
    async () => {
      freshCalls++
      return '<div>99 FAILURES</div><div>Competition 100%</div>'
    },
    true,
  )
  assert.equal(freshCalls, 1)
  assert.equal(fresh.failures, 99)
  clearCategoryCache()
})

test('site: aborting one caller on shared in-flight readCategory does not abort the other', async () => {
  clearCategoryCache()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const c1 = new AbortController()
  const c2 = new AbortController()
  let fetches = 0
  const get = async () => {
    fetches++
    await gate
    return '<div>77 FAILURES</div><div>Competition 100%</div>'
  }

  const p1 = readCategory('Energy', get, true, c1.signal)
  const p2 = readCategory('Energy', get, true, c2.signal)
  c1.abort(Error('caller 1 aborted'))
  await assert.rejects(() => p1, /caller 1 aborted/)

  release()
  const res2 = await p2
  assert.equal(res2.failures, 77)
  assert.equal(fetches, 1)
  clearCategoryCache()
})

test('site: readCategory honors AbortSignal when useCache is false', async () => {
  clearCategoryCache()
  const preAborted = new AbortController()
  preAborted.abort(Error('pre-aborted uncached'))
  let calls = 0
  await assert.rejects(
    () =>
      readCategory(
        'Energy',
        async () => {
          calls++
          return '<div>10 FAILURES</div><div>Competition 100%</div>'
        },
        false,
        preAborted.signal,
      ),
    /pre-aborted uncached/,
  )
  assert.equal(calls, 0)

  const midController = new AbortController()
  await assert.rejects(
    () =>
      readCategory(
        'Energy',
        async () => {
          midController.abort(Error('mid-aborted uncached'))
          return '<div>10 FAILURES</div><div>Competition 100%</div>'
        },
        false,
        midController.signal,
      ),
    /mid-aborted uncached/,
  )
})
