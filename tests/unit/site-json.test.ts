import test from 'node:test'
import assert from 'node:assert/strict'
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
