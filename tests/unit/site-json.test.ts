import test from 'node:test'
import assert from 'node:assert/strict'
import { clearCategoryCache, readCategory } from '../../src/loot-drop/site.ts'
import {
  clearSiteJsonCache,
  fetchSiteJson,
  parseCanonicalGlobalBaseline,
  readCategoryBundle,
} from '../../src/loot-drop/site-json.ts'
import type { CategoryStats } from '../../src/domain/types.ts'

const origin = 'https://www.loot-drop.io'
const articlesUrl = origin + '/data/product-type-articles.json'
const dbStatsUrl = origin + '/api/database-stats'

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

function baseArticlesPayload() {
  const longReason = 'R'.repeat(300)
  return {
    generatedAt: '2026-04-01T00:00:00Z',
    articles: {
      saas: {
        meta: {
          name: 'SaaS',
          slug: 'saas',
          count: 100,
          totalBurnedFormatted: '$1.2B',
          avgLifespan: 2.5,
          codBreakdown: [
            { cause: 'No Market Need', count: 40, percentage: '40' },
            { cause: 'Competition', count: 35, percentage: 35 },
            { cause: 'Unit Economics', count: 25, percentage: '25' },
          ],
          topFunded: [{ name: 'Secret Co', funding: '$999M' }],
        },
        foundersPlaybook: {
          redFlags: ['rf1', 'rf2', 'rf3', 'rf4', 'rf5'],
          metricsToWatch: ['m1', 'm2', 'm3', 'm4', 'm5'],
          keyTakeaways: ['k1', 'k2', 'k3', 'k4'],
        },
        relatedTypes: [
          { slug: 'devtools', reason: longReason },
          { slug: 'marketplace', reason: 'Shared distribution traps.' },
          { slug: 'fintech', reason: 'CAC pressure.' },
          { slug: 'edtech', reason: 'Should be sliced out.' },
        ],
        topFunded: [{ name: 'Should Never Leak' }],
      },
      energy: {
        meta: {
          name: 'Energy',
          slug: 'energy',
          count: 40,
          codBreakdown: [
            { cause: 'Unit Economics', count: 24, percentage: 60 },
            { cause: 'Legal/Regulatory', count: 16, percentage: 40 },
          ],
        },
      },
      hardware: {
        meta: {
          name: 'Hardware',
          slug: 'hardware',
          count: 39,
          codBreakdown: [
            { cause: 'Product/Tech Failure', count: 20, percentage: 51 },
            { cause: 'Unit Economics', count: 19, percentage: 49 },
          ],
        },
      },
    },
  }
}

const fallbackStats: CategoryStats = {
  url: origin + '/deep-dive/saas',
  failures: 35,
  sharesPercent: { 'No Market Need': 50, Competition: 50 },
  capital: '$500M',
  averageYears: '3.0',
}

test('valid 3-endpoint parallel parse slices playbook/relatedTypes and does not leak topFunded', async () => {
  clearSiteJsonCache()
  const calls: string[] = []
  const fetcher: typeof fetch = async (input) => {
    const url = String(input)
    calls.push(url)
    if (url === articlesUrl) return jsonResponse(baseArticlesPayload())
    if (url === dbStatsUrl) {
      return jsonResponse({
        topCauses: [
          { cause: 'No Market Need', count: 60 },
          { cause: 'Competition', count: 40 },
        ],
        marketDistribution: { low: 0, medium: 0, high: 0 },
      })
    }
    if (url === `${origin}/api/database-explore?productType=SaaS&pageSize=1`) {
      return jsonResponse({ total: 106 })
    }
    throw Error('Unexpected URL: ' + url)
  }

  const bundle = await readCategoryBundle('SaaS', { fetcher })
  assert.equal(calls.length, 3)
  assert.ok(!calls.some((u) => u.includes('rebuilds-list')))
  assert.equal(bundle.statsSource, 'json')
  assert.equal(bundle.staticSnapshotDate, '2026-04-01T00:00:00Z')
  assert.deepEqual(bundle.stats, {
    url: origin + '/deep-dive/saas',
    failures: 100,
    sharesPercent: { 'No Market Need': 40, Competition: 35, 'Unit Economics': 25 },
    capital: '$1.2B',
    averageYears: '2.5',
  })
  assert.equal(bundle.liveCount, 106)
  assert.equal(bundle.freshnessGap, 6)
  assert.equal(bundle.smallSampleWarning, false)
  assert.equal(bundle.globalCanonicalTotal, 100)
  assert.deepEqual(bundle.globalBaseline, {
    'No Market Need': { count: 60, sharePercent: 60 },
    Competition: { count: 40, sharePercent: 40 },
  })
  assert.deepEqual(bundle.playbook, {
    redFlags: ['rf1', 'rf2', 'rf3', 'rf4'],
    metricsToWatch: ['m1', 'm2', 'm3', 'm4'],
    keyTakeaways: ['k1', 'k2', 'k3'],
  })
  assert.equal(bundle.relatedTypes.length, 3)
  assert.equal(bundle.relatedTypes[0].slug, 'devtools')
  assert.equal(bundle.relatedTypes[0].reason.length, 240)
  assert.ok(!JSON.stringify(bundle).includes('topFunded'))
  assert.ok(!JSON.stringify(bundle).includes('Secret Co'))
  assert.deepEqual(bundle.enrichmentWarnings, [])
})

test('parseCanonicalGlobalBaseline filters dirty prose row and ignores broken marketDistribution', async () => {
  clearSiteJsonCache()
  const parsed = parseCanonicalGlobalBaseline([
    { cause: 'No Market Need', count: 30 },
    { cause: 'Competition', count: 10 },
    { cause: 'They tried to pivot three times and lost focus', count: 5 },
  ])
  assert.equal(parsed.droppedCount, 1)
  assert.equal(parsed.canonicalTotal, 40)
  assert.deepEqual(parsed.baseline, {
    'No Market Need': { count: 30, sharePercent: 75 },
    Competition: { count: 10, sharePercent: 25 },
  })

  const fetcher: typeof fetch = async (input) => {
    const url = String(input)
    if (url === articlesUrl) return jsonResponse(baseArticlesPayload())
    if (url === dbStatsUrl) {
      return jsonResponse({
        topCauses: [
          { cause: 'No Market Need', count: 30 },
          { cause: 'Competition', count: 10 },
          { cause: 'Narrative prose row not in taxonomy', count: 7 },
        ],
        marketDistribution: { low: 0, medium: 0, high: 0 },
      })
    }
    return jsonResponse({ total: 100 })
  }

  const bundle = await readCategoryBundle('SaaS', { fetcher })
  assert.equal(bundle.globalCanonicalTotal, 40)
  assert.equal(bundle.enrichmentWarnings.length, 1)
  assert.match(bundle.enrichmentWarnings[0], /Dropped 1 non-canonical/)
  assert.ok(!JSON.stringify(bundle).includes('marketDistribution'))
})

test('freshnessGap handles positive and negative drift and smallSampleWarning boundary', async () => {
  clearSiteJsonCache()
  const makeFetcher = (totalByType: Record<string, number>): typeof fetch => {
    return async (input) => {
      const url = String(input)
      if (url === articlesUrl) return jsonResponse(baseArticlesPayload())
      if (url === dbStatsUrl)
        return jsonResponse({ topCauses: [{ cause: 'Competition', count: 50 }] })
      const parsed = new URL(url)
      const pt = parsed.searchParams.get('productType') ?? ''
      return jsonResponse({ total: totalByType[pt] })
    }
  }

  const hardware = await readCategoryBundle('Hardware', { fetcher: makeFetcher({ Hardware: 45 }) })
  assert.equal(hardware.stats.failures, 39)
  assert.equal(hardware.freshnessGap, 6)
  assert.equal(hardware.smallSampleWarning, true)

  const energy = await readCategoryBundle('Energy', { fetcher: makeFetcher({ Energy: 39 }) })
  assert.equal(energy.stats.failures, 40)
  assert.equal(energy.freshnessGap, -1)
  assert.equal(energy.smallSampleWarning, false)
})

test('soft timeout and HTTP 500 on enrichment endpoints degrade gracefully', async () => {
  clearSiteJsonCache()
  let aborted = false
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input)
    if (url === articlesUrl) return jsonResponse(baseArticlesPayload())
    if (url === dbStatsUrl) return jsonResponse({ error: 'boom' }, 500)
    if (url.includes('/api/database-explore')) {
      return new Promise<Response>((_, reject) => {
        const keepAlive = setTimeout(() => reject(Error('test safety timeout')), 500)
        init?.signal?.addEventListener('abort', () => {
          aborted = true
          clearTimeout(keepAlive)
          reject(init.signal?.reason ?? Error('timeout'))
        })
      })
    }
    throw Error('Unexpected URL: ' + url)
  }

  const bundle = await readCategoryBundle('SaaS', { fetcher, softTimeoutMs: 40 })
  assert.equal(aborted, true)
  assert.equal(bundle.statsSource, 'json')
  assert.equal(bundle.stats.failures, 100)
  assert.equal(bundle.globalCanonicalTotal, null)
  assert.equal(bundle.globalBaseline, null)
  assert.equal(bundle.liveCount, null)
  assert.equal(bundle.freshnessGap, null)
  assert.equal(bundle.enrichmentWarnings.length, 2)
  assert.ok(bundle.enrichmentWarnings.some((w) => /database-stats/i.test(w) && /500/.test(w)))
  assert.ok(bundle.enrichmentWarnings.some((w) => /database-explore/i.test(w)))
})

test('15m TTL cache is reused across two different categories', async () => {
  clearSiteJsonCache()
  const counts = new Map<string, number>()
  const fetcher: typeof fetch = async (input) => {
    const url = String(input)
    counts.set(url, (counts.get(url) ?? 0) + 1)
    if (url === articlesUrl) return jsonResponse(baseArticlesPayload())
    if (url === dbStatsUrl)
      return jsonResponse({ topCauses: [{ cause: 'Competition', count: 100 }] })
    if (url.includes('productType=SaaS')) return jsonResponse({ total: 102 })
    if (url.includes('productType=Energy')) return jsonResponse({ total: 41 })
    throw Error('Unexpected URL: ' + url)
  }

  const saas = await readCategoryBundle('SaaS', { fetcher, useCache: true })
  const energy = await readCategoryBundle('Energy', { fetcher, useCache: true })
  assert.equal(saas.statsSource, 'json')
  assert.equal(energy.statsSource, 'json')
  assert.equal(counts.get(articlesUrl), 1)
  assert.equal(counts.get(dbStatsUrl), 1)
  assert.equal(saas.freshnessGap, 2)
  assert.equal(energy.freshnessGap, 1)
})

test('primary JSON failure and unknown slug trigger htmlReader fallback', async () => {
  clearSiteJsonCache()
  const failingFetcher: typeof fetch = async (input) => {
    const url = String(input)
    if (url === articlesUrl) return jsonResponse({ error: 'down' }, 503)
    return jsonResponse({ topCauses: [] })
  }
  const failed = await readCategoryBundle('SaaS', {
    fetcher: failingFetcher,
    htmlReader: async () => fallbackStats,
  })
  assert.equal(failed.statsSource, 'html')
  assert.deepEqual(failed.stats, fallbackStats)
  assert.equal(failed.smallSampleWarning, true)
  assert.equal(failed.enrichmentWarnings.length, 1)
  assert.match(failed.enrichmentWarnings[0], /503/)

  const okFetcher: typeof fetch = async (input) => {
    const url = String(input)
    if (url === articlesUrl) return jsonResponse(baseArticlesPayload())
    return jsonResponse({ total: 10 })
  }
  const unknown = await readCategoryBundle('Unknown Vertical', {
    fetcher: okFetcher,
    htmlReader: async () => ({ ...fallbackStats, url: origin + '/deep-dive/unknown-vertical' }),
  })
  assert.equal(unknown.statsSource, 'html')
  assert.equal(unknown.enrichmentWarnings.length, 1)
  assert.match(unknown.enrichmentWarnings[0], /unknown-vertical/)
})

test('rejects cross-origin URLs and 302 redirects', async () => {
  clearSiteJsonCache()
  let called = false
  await assert.rejects(
    () =>
      fetchSiteJson('https://evil.example/data/product-type-articles.json', 1000, async () => {
        called = true
        return jsonResponse({})
      }),
    /Only Loot Drop URLs are allowed/,
  )
  assert.equal(called, false)

  await assert.rejects(
    () => fetchSiteJson('https://user:pass@www.loot-drop.io/api/database-stats', 1000),
    /Only Loot Drop URLs are allowed/,
  )

  const redirectFetcher: typeof fetch = async (_input, init) => {
    assert.equal(init?.redirect, 'manual')
    return new Response(null, {
      status: 302,
      headers: { location: 'https://evil.example/phish' },
    })
  }
  await assert.rejects(
    () => fetchSiteJson(articlesUrl, 1000, redirectFetcher),
    /redirect rejected: HTTP 302/i,
  )

  const bundle = await readCategoryBundle('SaaS', {
    fetcher: redirectFetcher,
    htmlReader: async () => fallbackStats,
  })
  assert.equal(bundle.statsSource, 'html')
  assert.match(bundle.enrichmentWarnings[0], /302/)
})

test('HTML fallback respects deps.fetcher and deps.useCache: false without touching global fetch or cache', async () => {
  clearSiteJsonCache()
  clearCategoryCache()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => {
    throw Error('global fetch must not be called')
  }
  try {
    let htmlFetches = 0
    const fetcher: typeof fetch = async (input) => {
      const url = String(input)
      if (url === articlesUrl) return jsonResponse({ error: 'down' }, 503)
      if (url === dbStatsUrl) return jsonResponse({ topCauses: [] })
      if (url === `${origin}/deep-dive/saas`) {
        htmlFetches++
        return new Response(
          '<div>35 FAILURES</div><div>No Market Need 50%</div><div>Competition 50%</div>',
        )
      }
      if (url.includes('/api/database-explore')) return jsonResponse({ total: 35 })
      throw Error('Unexpected URL: ' + url)
    }

    const first = await readCategoryBundle('SaaS', { fetcher, useCache: false })
    const second = await readCategoryBundle('SaaS', { fetcher, useCache: false })
    assert.equal(first.statsSource, 'html')
    assert.equal(second.statsSource, 'html')
    assert.equal(first.stats.failures, 35)
    assert.equal(htmlFetches, 2)

    // Verify global categoryCache was not populated by useCache: false fallback.
    let cacheProbeCalled = false
    const probe = await readCategory(
      'SaaS',
      async () => {
        cacheProbeCalled = true
        return '<div>100 FAILURES</div><div>Competition 100%</div>'
      },
      true,
    )
    assert.equal(cacheProbeCalled, true)
    assert.equal(probe.failures, 100)
  } finally {
    globalThis.fetch = originalFetch
    clearCategoryCache()
  }
})

test('in-flight deduplication shares concurrent requests across articles, database-stats, and explore', async () => {
  clearSiteJsonCache()
  const counts = new Map<string, number>()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const fetcher: typeof fetch = async (input) => {
    const url = String(input)
    counts.set(url, (counts.get(url) ?? 0) + 1)
    await gate
    if (url === articlesUrl) return jsonResponse(baseArticlesPayload())
    if (url === dbStatsUrl) {
      return jsonResponse({ topCauses: [{ cause: 'Competition', count: 100 }] })
    }
    if (url.includes('/api/database-explore')) return jsonResponse({ total: 105 })
    throw Error('Unexpected URL: ' + url)
  }

  const p1 = readCategoryBundle('SaaS', { fetcher, useCache: true })
  const p2 = readCategoryBundle('SaaS', { fetcher, useCache: true })
  release()
  const [r1, r2] = await Promise.all([p1, p2])

  assert.equal(r1.statsSource, 'json')
  assert.equal(r2.statsSource, 'json')
  assert.equal(r1.liveCount, 105)
  assert.equal(r2.liveCount, 105)
  assert.equal(counts.get(articlesUrl), 1)
  assert.equal(counts.get(dbStatsUrl), 1)
  assert.equal(counts.get(`${origin}/api/database-explore?productType=SaaS&pageSize=1`), 1)
})

test('exploreCache is case-insensitive and bounded to 256 entries', async () => {
  clearSiteJsonCache()
  const exploreCalls = new Map<string, number>()
  const articles: Record<string, unknown> = { ...baseArticlesPayload().articles }
  for (let i = 0; i < 260; i++) {
    const slug = `cat-${i}`
    articles[slug] = {
      meta: {
        name: `Cat ${i}`,
        slug,
        count: 50,
        codBreakdown: [{ cause: 'Competition', count: 50, percentage: 100 }],
      },
    }
  }
  const fetcher: typeof fetch = async (input) => {
    const url = String(input)
    if (url === articlesUrl) return jsonResponse({ generatedAt: '2026-04-01', articles })
    if (url === dbStatsUrl) {
      return jsonResponse({ topCauses: [{ cause: 'Competition', count: 100 }] })
    }
    const pt = new URL(url).searchParams.get('productType') ?? ''
    exploreCalls.set(pt.toLowerCase(), (exploreCalls.get(pt.toLowerCase()) ?? 0) + 1)
    return jsonResponse({ total: 55 })
  }

  // Case-insensitive reuse: "SaaS" then "saas" hits the same cached entry.
  await readCategoryBundle('SaaS', { fetcher, useCache: true })
  await readCategoryBundle('saas', { fetcher, useCache: true })
  assert.equal(exploreCalls.get('saas'), 1)

  // Fill beyond 256 unique explore entries to evict oldest ('saas').
  for (let i = 0; i < 260; i++) {
    await readCategoryBundle(`Cat ${i}`, { fetcher, useCache: true })
  }
  // 'saas' should have been evicted so requesting it triggers a second fetch.
  await readCategoryBundle('SaaS', { fetcher, useCache: true })
  assert.equal(exploreCalls.get('saas'), 2)
})

test('slug input avoids redundant second database-explore call', async () => {
  clearSiteJsonCache()
  const exploreQueries: string[] = []
  const payload = {
    generatedAt: '2026-04-01T00:00:00Z',
    articles: {
      'developer-tools': {
        meta: {
          name: 'Developer Tools',
          slug: 'developer-tools',
          count: 80,
          codBreakdown: [{ cause: 'Competition', count: 80, percentage: 100 }],
        },
      },
    },
  }
  const fetcher: typeof fetch = async (input) => {
    const url = String(input)
    if (url === articlesUrl) return jsonResponse(payload)
    if (url === dbStatsUrl) {
      return jsonResponse({ topCauses: [{ cause: 'Competition', count: 80 }] })
    }
    if (url.includes('/api/database-explore')) {
      exploreQueries.push(new URL(url).searchParams.get('productType') ?? '')
      return jsonResponse({ total: 82 })
    }
    throw Error('Unexpected URL: ' + url)
  }

  const bundle = await readCategoryBundle('developer-tools', { fetcher })
  assert.deepEqual(exploreQueries, ['Developer Tools'])
  assert.equal(bundle.liveCount, 82)
  assert.equal(bundle.freshnessGap, 2)
  assert.deepEqual(bundle.enrichmentWarnings, [])

  // Mixed-case slug also avoids a redundant second explore call
  exploreQueries.length = 0
  const mixed = await readCategoryBundle('Developer-Tools', { fetcher })
  assert.deepEqual(exploreQueries, ['Developer Tools'])
  assert.equal(mixed.liveCount, 82)
})

test('sanitizes playbook/relatedTypes/avgLifespan and emits empty topCauses and negative freshnessGap warnings', async () => {
  clearSiteJsonCache()
  const longItem = 'X'.repeat(300)
  const longSlug = 's'.repeat(120)
  const payload = {
    generatedAt: '2026-04-01T00:00:00Z',
    articles: {
      saas: {
        meta: {
          name: 'SaaS',
          slug: 'saas',
          count: 100,
          avgLifespan: {},
          codBreakdown: [{ cause: 'Competition', count: 100, percentage: 100 }],
        },
        foundersPlaybook: {
          redFlags: [longItem],
          metricsToWatch: ['   '],
          keyTakeaways: [],
        },
        relatedTypes: [
          { slug: longSlug, reason: '  Valid reason  ' },
          { slug: 'empty-reason', reason: '   ' },
          { slug: 'second', reason: 'Kept' },
        ],
      },
      empty: {
        meta: {
          name: 'Empty',
          slug: 'empty',
          count: 50,
          avgLifespan: Number.NaN,
          codBreakdown: [{ cause: 'Competition', count: 50, percentage: 100 }],
        },
        foundersPlaybook: {
          redFlags: ['  '],
          metricsToWatch: [],
          keyTakeaways: [123],
        },
      },
    },
  }
  const fetcher: typeof fetch = async (input) => {
    const url = String(input)
    if (url === articlesUrl) return jsonResponse(payload)
    if (url === dbStatsUrl) return jsonResponse({ topCauses: [] })
    if (url.includes('productType=SaaS')) return jsonResponse({ total: 95 })
    return jsonResponse({ total: 50 })
  }

  const saas = await readCategoryBundle('SaaS', { fetcher })
  assert.equal(saas.stats.averageYears, null)
  assert.equal(saas.playbook?.redFlags[0].length, 240)
  assert.deepEqual(saas.relatedTypes, [
    { slug: 's'.repeat(80), reason: 'Valid reason' },
    { slug: 'second', reason: 'Kept' },
  ])
  assert.ok(saas.enrichmentWarnings.some((w) => /topCauses.*missing or empty/i.test(w)))
  assert.ok(saas.enrichmentWarnings.some((w) => /lower than snapshot count/i.test(w)))

  const empty = await readCategoryBundle('Empty', { fetcher })
  assert.equal(empty.stats.averageYears, null)
  assert.equal(empty.playbook, null)
})

test('fetchSiteJson cancels body on 3xx/non-2xx, rejects invalid UTF-8, and honors external AbortSignal', async () => {
  clearSiteJsonCache()

  let cancelled302 = false
  const redirectRes = new Response(
    new ReadableStream({
      cancel() {
        cancelled302 = true
      },
    }),
    { status: 302, headers: { location: 'https://evil.example/' } },
  )
  await assert.rejects(
    () => fetchSiteJson(articlesUrl, 1000, async () => redirectRes),
    /redirect rejected: HTTP 302/i,
  )
  assert.equal(cancelled302, true)

  let cancelled500 = false
  const errRes = new Response(
    new ReadableStream({
      cancel() {
        cancelled500 = true
      },
    }),
    { status: 500 },
  )
  await assert.rejects(
    () => fetchSiteJson(articlesUrl, 1000, async () => errRes),
    /Loot Drop HTTP 500/,
  )
  assert.equal(cancelled500, true)

  const invalidUtf8Res = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([0xff, 0xfe]))
        controller.close()
      },
    }),
    { status: 200 },
  )
  await assert.rejects(() => fetchSiteJson(articlesUrl, 1000, async () => invalidUtf8Res))

  const controller = new AbortController()
  let abortedObserved = false
  const abortingFetcher: typeof fetch = async (_input, init) =>
    new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => {
        abortedObserved = true
        reject(init.signal?.reason ?? Error('aborted'))
      })
      setTimeout(() => controller.abort(Error('caller cancelled')), 10)
    })
  await assert.rejects(
    () => fetchSiteJson(articlesUrl, 5000, abortingFetcher, controller.signal),
    /caller cancelled/i,
  )
  assert.equal(abortedObserved, true)
})

test('stale in-flight requests do not repopulate site-json caches after clearSiteJsonCache', async () => {
  clearSiteJsonCache()
  let releaseStale!: () => void
  const staleGate = new Promise<void>((resolve) => {
    releaseStale = resolve
  })
  const staleFetcher: typeof fetch = async (input) => {
    const url = String(input)
    await staleGate
    if (url === articlesUrl) {
      return jsonResponse({
        generatedAt: '2020-01-01T00:00:00Z',
        articles: {
          saas: {
            meta: {
              name: 'SaaS',
              slug: 'saas',
              count: 10,
              codBreakdown: [{ cause: 'Competition', count: 10, percentage: 100 }],
            },
          },
        },
      })
    }
    if (url === dbStatsUrl) {
      return jsonResponse({ topCauses: [{ cause: 'Competition', count: 10 }] })
    }
    return jsonResponse({ total: 10 })
  }

  const stalePromise = readCategoryBundle('SaaS', { fetcher: staleFetcher, useCache: true })
  clearSiteJsonCache()
  releaseStale()
  const stale = await stalePromise
  assert.equal(stale.stats.failures, 10)

  const freshCounts = new Map<string, number>()
  const freshFetcher: typeof fetch = async (input) => {
    const url = String(input)
    freshCounts.set(url, (freshCounts.get(url) ?? 0) + 1)
    if (url === articlesUrl) return jsonResponse(baseArticlesPayload())
    if (url === dbStatsUrl) {
      return jsonResponse({ topCauses: [{ cause: 'Competition', count: 100 }] })
    }
    return jsonResponse({ total: 107 })
  }

  const fresh = await readCategoryBundle('SaaS', { fetcher: freshFetcher, useCache: true })
  assert.equal(fresh.stats.failures, 100)
  assert.equal(fresh.globalCanonicalTotal, 100)
  assert.equal(fresh.liveCount, 107)
  assert.equal(freshCounts.get(articlesUrl), 1)
  assert.equal(freshCounts.get(dbStatsUrl), 1)
  assert.equal(freshCounts.get(`${origin}/api/database-explore?productType=SaaS&pageSize=1`), 1)
})

test('avgLifespan rejects negative numbers, non-finite/negative strings, negative units, and >64 chars', async () => {
  clearSiteJsonCache()
  const badValues: unknown[] = [
    -2,
    '-2.5',
    'NaN',
    'Infinity',
    '-Infinity',
    '+Infinity',
    '-0',
    '-2 yrs',
    '2'.repeat(65),
  ]
  const articles: Record<string, unknown> = {}
  badValues.forEach((avgLifespan, idx) => {
    articles[`bad-${idx}`] = {
      meta: {
        name: `Bad ${idx}`,
        slug: `bad-${idx}`,
        count: 50,
        avgLifespan,
        codBreakdown: [{ cause: 'Competition', count: 50, percentage: 100 }],
      },
    }
  })
  const fetcher: typeof fetch = async (input) => {
    const url = String(input)
    if (url === articlesUrl) return jsonResponse({ generatedAt: '2026-04-01', articles })
    if (url === dbStatsUrl) {
      return jsonResponse({ topCauses: [{ cause: 'Competition', count: 50 }] })
    }
    return jsonResponse({ total: 50 })
  }

  for (let i = 0; i < badValues.length; i++) {
    const bundle = await readCategoryBundle(`bad-${i}`, { fetcher })
    assert.equal(bundle.stats.averageYears, null, String(badValues[i]))
  }
})

test('aborting caller 1 on shared in-flight readCategoryBundle does not abort caller 2', async () => {
  clearSiteJsonCache()
  const counts = new Map<string, number>()
  let releaseArticles!: () => void
  const articlesGate = new Promise<void>((resolve) => {
    releaseArticles = resolve
  })
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input)
    counts.set(url, (counts.get(url) ?? 0) + 1)
    if (init?.signal?.aborted) throw init.signal.reason ?? Error('aborted')
    if (url === articlesUrl) {
      await articlesGate
      return jsonResponse(baseArticlesPayload())
    }
    if (url === dbStatsUrl) {
      return jsonResponse({ topCauses: [{ cause: 'Competition', count: 100 }] })
    }
    if (url.includes('/api/database-explore')) return jsonResponse({ total: 105 })
    throw Error('Unexpected URL: ' + url)
  }

  const c1 = new AbortController()
  const c2 = new AbortController()
  const p1 = readCategoryBundle('SaaS', { fetcher, useCache: true, signal: c1.signal })
  const p2 = readCategoryBundle('SaaS', { fetcher, useCache: true, signal: c2.signal })

  c1.abort(Error('caller 1 cancelled'))
  await assert.rejects(() => p1, /caller 1 cancelled/)

  releaseArticles()
  const r2 = await p2
  assert.equal(r2.statsSource, 'json')
  assert.equal(r2.stats.failures, 100)
  assert.equal(r2.liveCount, 105)
  assert.equal(counts.get(articlesUrl), 1)
  assert.equal(counts.get(dbStatsUrl), 1)
})

test('getExploreCount rejects unsafe integer totals', async () => {
  clearSiteJsonCache()
  const fetcher: typeof fetch = async (input) => {
    const url = String(input)
    if (url === articlesUrl) return jsonResponse(baseArticlesPayload())
    if (url === dbStatsUrl) {
      return jsonResponse({ topCauses: [{ cause: 'Competition', count: 100 }] })
    }
    return jsonResponse({ total: Number.MAX_SAFE_INTEGER + 1 })
  }

  const bundle = await readCategoryBundle('SaaS', { fetcher })
  assert.equal(bundle.statsSource, 'json')
  assert.equal(bundle.liveCount, null)
  assert.equal(bundle.freshnessGap, null)
  assert.ok(bundle.enrichmentWarnings.some((w) => /Invalid database-explore total/i.test(w)))
})

test('readCategoryBundle short-circuits on pre-aborted and mid-flight aborted signals without HTML fallback', async () => {
  for (const useCache of [true, false]) {
    clearSiteJsonCache()
    let fetches = 0
    let htmlCalls = 0
    const preAborted = new AbortController()
    preAborted.abort(Error('pre-aborted'))

    await assert.rejects(
      () =>
        readCategoryBundle('SaaS', {
          useCache,
          signal: preAborted.signal,
          fetcher: async () => {
            fetches++
            return jsonResponse(baseArticlesPayload())
          },
          htmlReader: async () => {
            htmlCalls++
            return fallbackStats
          },
        }),
      /pre-aborted/,
    )
    assert.equal(fetches, 0)
    assert.equal(htmlCalls, 0)

    const midController = new AbortController()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const pending = readCategoryBundle('SaaS', {
      useCache,
      signal: midController.signal,
      fetcher: async (input) => {
        const url = String(input)
        await gate
        if (url === articlesUrl) return jsonResponse(baseArticlesPayload())
        if (url === dbStatsUrl) {
          return jsonResponse({ topCauses: [{ cause: 'Competition', count: 100 }] })
        }
        return jsonResponse({ total: 100 })
      },
      htmlReader: async () => {
        htmlCalls++
        return fallbackStats
      },
    })
    midController.abort(Error('mid-flight abort'))
    release()
    await assert.rejects(() => pending, /mid-flight abort/)
    assert.equal(htmlCalls, 0)
  }
})

test('parseArticleStats rejects unsafe integer meta.count and triggers fallback', async () => {
  clearSiteJsonCache()
  const payload = {
    generatedAt: '2026-04-01T00:00:00Z',
    articles: {
      saas: {
        meta: {
          name: 'SaaS',
          slug: 'saas',
          count: Number.MAX_SAFE_INTEGER + 1,
          codBreakdown: [{ cause: 'Competition', count: 100, percentage: 100 }],
        },
      },
    },
  }
  const bundle = await readCategoryBundle('SaaS', {
    fetcher: async (input) => {
      if (String(input) === articlesUrl) return jsonResponse(payload)
      return jsonResponse({ topCauses: [] })
    },
    htmlReader: async () => fallbackStats,
  })
  assert.equal(bundle.statsSource, 'html')
  assert.ok(bundle.enrichmentWarnings.some((w) => /Invalid article failure count/i.test(w)))
})

test('readCategoryBundle rethrows aborts during second explore call and HTML fallback', async () => {
  clearSiteJsonCache()
  const secondExploreController = new AbortController()
  const renamePayload = {
    generatedAt: '2026-04-01T00:00:00Z',
    articles: {
      'dev-tools': {
        meta: {
          name: 'Developer Tools',
          slug: 'dev-tools',
          count: 80,
          codBreakdown: [{ cause: 'Competition', count: 80, percentage: 100 }],
        },
      },
    },
  }
  await assert.rejects(
    () =>
      readCategoryBundle('Dev Tools', {
        signal: secondExploreController.signal,
        fetcher: async (input) => {
          const url = String(input)
          if (url === articlesUrl) return jsonResponse(renamePayload)
          if (url === dbStatsUrl) {
            return jsonResponse({ topCauses: [{ cause: 'Competition', count: 80 }] })
          }
          if (url.includes('productType=Developer%20Tools')) {
            secondExploreController.abort(Error('second explore aborted'))
            throw secondExploreController.signal.reason
          }
          return jsonResponse({ total: 80 })
        },
      }),
    /second explore aborted/,
  )

  clearSiteJsonCache()
  const resolvedAbortController = new AbortController()
  await assert.rejects(
    () =>
      readCategoryBundle('Dev Tools', {
        signal: resolvedAbortController.signal,
        fetcher: async (input) => {
          const url = String(input)
          if (url === articlesUrl) return jsonResponse(renamePayload)
          if (url === dbStatsUrl) {
            return jsonResponse({ topCauses: [{ cause: 'Competition', count: 80 }] })
          }
          if (url.includes('productType=Developer%20Tools')) {
            resolvedAbortController.abort(Error('second explore aborted on resolve'))
            return jsonResponse({ total: 80 })
          }
          return jsonResponse({ total: 80 })
        },
      }),
    /second explore aborted on resolve/,
  )

  clearSiteJsonCache()
  const fallbackController = new AbortController()
  await assert.rejects(
    () =>
      readCategoryBundle('SaaS', {
        signal: fallbackController.signal,
        fetcher: async () => jsonResponse({ error: 'down' }, 503),
        htmlReader: async () => {
          fallbackController.abort(Error('fallback aborted'))
          return fallbackStats
        },
      }),
    /fallback aborted/,
  )
})

test('parseCanonicalGlobalBaseline guards against finite total overflow', () => {
  const overflowed = parseCanonicalGlobalBaseline([
    { cause: 'Competition', count: Number.MAX_VALUE },
    { cause: 'No Market Need', count: Number.MAX_VALUE },
  ])
  assert.deepEqual(overflowed, { baseline: {}, canonicalTotal: 0, droppedCount: 2 })
})
