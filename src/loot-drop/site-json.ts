import { distributionError } from '../domain/scoring.ts'
import {
  SMALL_SAMPLE_THRESHOLD,
  categoryUrl,
  errorMessage,
  httpReader,
  origin,
  readCategory,
} from './site.ts'
import { CAUSES } from '../domain/types.ts'
import type {
  CategoryBundle,
  CategoryReader,
  CategoryStats,
  Cause,
  GlobalBaseline,
  Playbook,
  RelatedType,
} from '../domain/types.ts'

const ARTICLES_URL = origin + '/data/product-type-articles.json'
const DATABASE_STATS_URL = origin + '/api/database-stats'
const DATABASE_EXPLORE_URL = origin + '/api/database-explore'
const DEFAULT_PRIMARY_TIMEOUT_MS = 12_000
const DEFAULT_SOFT_TIMEOUT_MS = 3_000
const CACHE_TTL_MS = 15 * 60 * 1000
const MAX_CACHE_ENTRIES = 256
const MAX_RESPONSE_BYTES = 4_000_000
const MAX_ITEM_LENGTH = 240
const MAX_REASON_LENGTH = 240
const MAX_SLUG_LENGTH = 80
const MAX_AVG_LIFESPAN_LENGTH = 64

const canonicalCauseMap = new Map<string, Cause>(CAUSES.map((c) => [c.toLowerCase(), c]))

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

interface ArticlesPayload {
  generatedAt?: unknown
  articles: Record<string, unknown>
}

interface DatabaseStatsPayload {
  topCauses?: unknown
}

let articlesCache: CacheEntry<ArticlesPayload> | null = null
let databaseStatsCache: CacheEntry<DatabaseStatsPayload> | null = null
const exploreCache = new Map<string, CacheEntry<number>>()
let inFlightArticles: Promise<ArticlesPayload> | null = null
let inFlightDatabaseStats: Promise<DatabaseStatsPayload> | null = null
const inFlightExplore = new Map<string, Promise<number>>()
let cacheGeneration = 0

export interface SiteJsonDeps {
  fetcher?: typeof fetch
  htmlReader?: CategoryReader
  useCache?: boolean
  softTimeoutMs?: number
  primaryTimeoutMs?: number
  signal?: AbortSignal
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function sameSite(value: string): string | null {
  try {
    const u = new URL(value, origin)
    return u.origin === origin && !u.username && !u.password ? u.href : null
  } catch {
    return null
  }
}

function setExploreCache(key: string, value: number, now: number): void {
  if (exploreCache.has(key)) exploreCache.delete(key)
  if (exploreCache.size >= MAX_CACHE_ENTRIES) {
    for (const [entryKey, entry] of exploreCache) {
      if (entry.expiresAt <= now) exploreCache.delete(entryKey)
    }
    while (exploreCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = exploreCache.keys().next().value
      if (oldest === undefined) break
      exploreCache.delete(oldest)
    }
  }
  exploreCache.set(key, { value, expiresAt: now + CACHE_TTL_MS })
}

export async function fetchSiteJson(
  url: string,
  timeoutMs: number,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<unknown> {
  const safeUrl = sameSite(url)
  if (!safeUrl) throw Error('Only Loot Drop URLs are allowed')
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const requestSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal
  let res: Response
  try {
    res = await fetcher(safeUrl, {
      redirect: 'manual',
      signal: requestSignal,
      headers: { accept: 'application/json' },
    })
  } catch (e) {
    throw Error('Loot Drop JSON request failed: ' + errorMessage(e), { cause: e })
  }
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    await res.body?.cancel().catch(() => {})
    throw Error('Loot Drop redirect rejected: HTTP ' + res.status)
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw Error('Loot Drop HTTP ' + res.status)
  }
  if (!res.body) throw Error('Empty HTTP response')
  let size = 0
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  const reader = res.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {})
        throw Error('HTTP response exceeded size limit')
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } catch (e) {
    await reader.cancel().catch(() => {})
    throw e
  } finally {
    reader.releaseLock()
  }
  try {
    return JSON.parse(text) as unknown
  } catch (e) {
    throw Error('Invalid JSON from Loot Drop: ' + errorMessage(e), { cause: e })
  }
}

export function clearSiteJsonCache(): void {
  cacheGeneration += 1
  articlesCache = null
  databaseStatsCache = null
  exploreCache.clear()
  inFlightArticles = null
  inFlightDatabaseStats = null
  inFlightExplore.clear()
}

export function parseCanonicalGlobalBaseline(topCauses: unknown): {
  baseline: GlobalBaseline
  canonicalTotal: number
  droppedCount: number
} {
  if (!Array.isArray(topCauses)) return { baseline: {}, canonicalTotal: 0, droppedCount: 0 }
  const counts = new Map<Cause, number>()
  let droppedCount = 0
  for (const row of topCauses) {
    if (!isRecord(row) || typeof row.cause !== 'string') {
      droppedCount += 1
      continue
    }
    const cause = canonicalCauseMap.get(row.cause.trim().toLowerCase())
    if (!cause || typeof row.count !== 'number' || !Number.isFinite(row.count) || row.count <= 0) {
      droppedCount += 1
      continue
    }
    counts.set(cause, (counts.get(cause) ?? 0) + row.count)
  }
  let canonicalTotal = 0
  for (const count of counts.values()) canonicalTotal += count
  if (!Number.isFinite(canonicalTotal)) {
    return { baseline: {}, canonicalTotal: 0, droppedCount: topCauses.length }
  }
  const baseline: GlobalBaseline = {}
  for (const [cause, count] of counts) {
    baseline[cause] = {
      count,
      sharePercent: canonicalTotal > 0 ? Math.round((count / canonicalTotal) * 10000) / 100 : 0,
    }
  }
  return { baseline, canonicalTotal, droppedCount }
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? Error('Request aborted'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? Error('Request aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

async function getArticles(
  fetcher: typeof fetch,
  timeoutMs: number,
  useCache: boolean,
  signal?: AbortSignal,
): Promise<ArticlesPayload> {
  if (useCache) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? Error('Request aborted'))
    }
    if (articlesCache) {
      if (articlesCache.expiresAt > performance.now()) return articlesCache.value
      articlesCache = null
    }
    if (inFlightArticles) return raceWithSignal(inFlightArticles, signal)
  }
  const generation = cacheGeneration
  const load = (async () => {
    const raw = await fetchSiteJson(ARTICLES_URL, timeoutMs, fetcher, useCache ? undefined : signal)
    if (!isRecord(raw) || !isRecord(raw.articles)) {
      throw Error('Invalid product-type-articles payload')
    }
    const payload: ArticlesPayload = { generatedAt: raw.generatedAt, articles: raw.articles }
    if (useCache && generation === cacheGeneration) {
      articlesCache = { value: payload, expiresAt: performance.now() + CACHE_TTL_MS }
    }
    return payload
  })()
  if (useCache) {
    inFlightArticles = load
    const cleanup = () => {
      if (inFlightArticles === load) inFlightArticles = null
    }
    load.then(cleanup, cleanup)
    return raceWithSignal(load, signal)
  }
  return load
}

async function getDatabaseStats(
  fetcher: typeof fetch,
  timeoutMs: number,
  useCache: boolean,
  signal?: AbortSignal,
): Promise<DatabaseStatsPayload> {
  if (useCache) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? Error('Request aborted'))
    }
    if (databaseStatsCache) {
      if (databaseStatsCache.expiresAt > performance.now()) return databaseStatsCache.value
      databaseStatsCache = null
    }
    if (inFlightDatabaseStats) return raceWithSignal(inFlightDatabaseStats, signal)
  }
  const generation = cacheGeneration
  const load = (async () => {
    const raw = await fetchSiteJson(
      DATABASE_STATS_URL,
      timeoutMs,
      fetcher,
      useCache ? undefined : signal,
    )
    if (!isRecord(raw)) throw Error('Invalid database-stats payload')
    // Intentionally ignore marketDistribution (broken upstream: all zeros).
    const payload: DatabaseStatsPayload = { topCauses: raw.topCauses }
    if (useCache && generation === cacheGeneration) {
      databaseStatsCache = { value: payload, expiresAt: performance.now() + CACHE_TTL_MS }
    }
    return payload
  })()
  if (useCache) {
    inFlightDatabaseStats = load
    const cleanup = () => {
      if (inFlightDatabaseStats === load) inFlightDatabaseStats = null
    }
    load.then(cleanup, cleanup)
    return raceWithSignal(load, signal)
  }
  return load
}

async function getExploreCount(
  name: string,
  fetcher: typeof fetch,
  timeoutMs: number,
  useCache: boolean,
  signal?: AbortSignal,
): Promise<number> {
  const queryName = name.trim()
  const cacheKey = queryName.toLowerCase()
  if (useCache) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? Error('Request aborted'))
    }
    const cached = exploreCache.get(cacheKey)
    if (cached) {
      if (cached.expiresAt > performance.now()) return cached.value
      exploreCache.delete(cacheKey)
    }
    const pending = inFlightExplore.get(cacheKey)
    if (pending) return raceWithSignal(pending, signal)
  }
  const generation = cacheGeneration
  const load = (async () => {
    const url = `${DATABASE_EXPLORE_URL}?productType=${encodeURIComponent(queryName)}&pageSize=1`
    const raw = await fetchSiteJson(url, timeoutMs, fetcher, useCache ? undefined : signal)
    if (
      !isRecord(raw) ||
      typeof raw.total !== 'number' ||
      !Number.isSafeInteger(raw.total) ||
      raw.total < 0
    ) {
      throw Error('Invalid database-explore total')
    }
    if (useCache && generation === cacheGeneration) {
      setExploreCache(cacheKey, raw.total, performance.now())
    }
    return raw.total
  })()
  if (useCache) {
    inFlightExplore.set(cacheKey, load)
    const cleanup = () => {
      if (inFlightExplore.get(cacheKey) === load) inFlightExplore.delete(cacheKey)
    }
    load.then(cleanup, cleanup)
    return raceWithSignal(load, signal)
  }
  return load
}

function cleanStringList(value: unknown, limit: number, maxLen = MAX_ITEM_LENGTH): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().slice(0, maxLen))
    .filter(Boolean)
    .slice(0, limit)
}

function parsePlaybook(raw: unknown): Playbook | null {
  if (!isRecord(raw)) return null
  const redFlags = cleanStringList(raw.redFlags, 4)
  const metricsToWatch = cleanStringList(raw.metricsToWatch, 4)
  const keyTakeaways = cleanStringList(raw.keyTakeaways, 3)
  if (!redFlags.length && !metricsToWatch.length && !keyTakeaways.length) return null
  return { redFlags, metricsToWatch, keyTakeaways }
}

function parseRelatedTypes(raw: unknown): RelatedType[] {
  if (!Array.isArray(raw)) return []
  const items: RelatedType[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.slug !== 'string' || typeof entry.reason !== 'string') {
      continue
    }
    const slug = entry.slug.trim().slice(0, MAX_SLUG_LENGTH)
    const reason = entry.reason.trim().slice(0, MAX_REASON_LENGTH)
    if (!slug || !reason) continue
    items.push({ slug, reason })
    if (items.length >= 3) break
  }
  return items
}

function parseAvgLifespan(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? String(value) : null
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_AVG_LIFESPAN_LENGTH) return null
  if (trimmed.startsWith('-')) return null
  if (/^[+-]?(?:nan|infinity)$/i.test(trimmed)) return null
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
    const num = Number(trimmed)
    return Number.isFinite(num) && num >= 0 ? trimmed : null
  }
  return trimmed
}

function parseArticleStats(article: Record<string, unknown>, url: string): CategoryStats {
  const meta = article.meta
  if (!isRecord(meta)) throw Error('Missing article meta')
  if (typeof meta.count !== 'number' || !Number.isSafeInteger(meta.count) || meta.count <= 0) {
    throw Error('Invalid article failure count')
  }
  if (!Array.isArray(meta.codBreakdown)) throw Error('Missing article codBreakdown')
  const sharesPercent: Partial<Record<Cause, number>> = {}
  for (const entry of meta.codBreakdown) {
    if (!isRecord(entry) || typeof entry.cause !== 'string') continue
    const cause = canonicalCauseMap.get(entry.cause.trim().toLowerCase())
    if (!cause) continue
    if (cause in sharesPercent) throw Error('Duplicate failure cause: ' + cause)
    const pct =
      typeof entry.percentage === 'number'
        ? entry.percentage
        : typeof entry.percentage === 'string' && entry.percentage.trim() !== ''
          ? Number(entry.percentage)
          : NaN
    sharesPercent[cause] = pct
  }
  const capital =
    typeof meta.totalBurnedFormatted === 'string' && meta.totalBurnedFormatted.trim()
      ? meta.totalBurnedFormatted.trim()
      : null
  const averageYears = parseAvgLifespan(meta.avgLifespan)
  const stats: CategoryStats = { url, failures: meta.count, sharesPercent, capital, averageYears }
  const issue = distributionError(stats)
  if (issue) throw Error(issue)
  return stats
}

export async function readCategoryBundle(
  category: string,
  deps: SiteJsonDeps = {},
): Promise<CategoryBundle> {
  deps.signal?.throwIfAborted()
  const url = categoryUrl(category)
  const slug = url.slice((origin + '/deep-dive/').length)
  const fetcher = deps.fetcher ?? fetch
  const useCache = deps.useCache ?? !deps.fetcher
  const primaryTimeoutMs = deps.primaryTimeoutMs ?? DEFAULT_PRIMARY_TIMEOUT_MS
  const softTimeoutMs = deps.softTimeoutMs ?? DEFAULT_SOFT_TIMEOUT_MS
  const initialExploreName = category.trim()
  const deferExplore = initialExploreName.toLowerCase() === slug
  const bundleGeneration = cacheGeneration

  const articlesPromise = getArticles(fetcher, primaryTimeoutMs, useCache, deps.signal)
  const dbStatsPromise = getDatabaseStats(fetcher, softTimeoutMs, useCache, deps.signal)
  dbStatsPromise.catch(() => {})
  const explorePromise = deferExplore
    ? null
    : getExploreCount(initialExploreName, fetcher, softTimeoutMs, useCache, deps.signal)
  explorePromise?.catch(() => {})

  const [articlesResult] = await Promise.allSettled([articlesPromise])
  deps.signal?.throwIfAborted()

  const fallback = async (reason: string): Promise<CategoryBundle> => {
    deps.signal?.throwIfAborted()
    const stats = deps.htmlReader
      ? await deps.htmlReader(category)
      : await readCategory(
          category,
          deps.fetcher ? httpReader(fetcher, useCache ? undefined : deps.signal) : undefined,
          useCache,
          deps.signal,
        )
    deps.signal?.throwIfAborted()
    return {
      stats,
      statsSource: 'html',
      staticSnapshotDate: null,
      liveCount: null,
      freshnessGap: null,
      smallSampleWarning: stats.failures < SMALL_SAMPLE_THRESHOLD,
      globalCanonicalTotal: null,
      globalBaseline: null,
      playbook: null,
      relatedTypes: [],
      enrichmentWarnings: ['JSON primary fetch failed; fell back to HTML: ' + reason],
    }
  }

  if (articlesResult.status === 'rejected') {
    return fallback(errorMessage(articlesResult.reason))
  }

  const payload = articlesResult.value
  if (!Object.hasOwn(payload.articles, slug)) {
    return fallback('Missing article for slug: ' + slug)
  }
  const article = payload.articles[slug]
  if (!isRecord(article)) {
    return fallback('Invalid article entry for slug: ' + slug)
  }

  let stats: CategoryStats
  try {
    stats = parseArticleStats(article, url)
  } catch (e) {
    return fallback(errorMessage(e))
  }

  const metaName =
    isRecord(article.meta) && typeof article.meta.name === 'string' ? article.meta.name.trim() : ''
  const followUpUseCache = useCache && bundleGeneration === cacheGeneration
  const [dbStatsResult, exploreResult] = await Promise.allSettled([
    dbStatsPromise,
    explorePromise ??
      getExploreCount(
        metaName || initialExploreName,
        fetcher,
        softTimeoutMs,
        followUpUseCache,
        deps.signal,
      ),
  ])
  deps.signal?.throwIfAborted()

  const enrichmentWarnings: string[] = []
  const staticSnapshotDate =
    typeof payload.generatedAt === 'string' && payload.generatedAt.trim()
      ? payload.generatedAt.trim()
      : null

  let globalCanonicalTotal: number | null = null
  let globalBaseline: GlobalBaseline | null = null
  if (dbStatsResult.status === 'fulfilled') {
    const parsed = parseCanonicalGlobalBaseline(dbStatsResult.value.topCauses)
    if (parsed.canonicalTotal > 0) {
      globalCanonicalTotal = parsed.canonicalTotal
      globalBaseline = parsed.baseline
    } else {
      enrichmentWarnings.push('database-stats topCauses missing or empty.')
    }
    if (parsed.droppedCount > 0) {
      enrichmentWarnings.push(
        `Dropped ${parsed.droppedCount} non-canonical row(s) from database-stats topCauses.`,
      )
    }
  } else {
    enrichmentWarnings.push('database-stats unavailable: ' + errorMessage(dbStatsResult.reason))
  }

  let liveCount: number | null = null
  if (!deferExplore && metaName && metaName.toLowerCase() !== initialExploreName.toLowerCase()) {
    try {
      liveCount = await getExploreCount(
        metaName,
        fetcher,
        softTimeoutMs,
        followUpUseCache,
        deps.signal,
      )
      deps.signal?.throwIfAborted()
    } catch (e) {
      deps.signal?.throwIfAborted()
      enrichmentWarnings.push('database-explore unavailable: ' + errorMessage(e))
    }
  } else if (exploreResult.status === 'fulfilled') {
    liveCount = exploreResult.value
  } else {
    enrichmentWarnings.push('database-explore unavailable: ' + errorMessage(exploreResult.reason))
  }

  const freshnessGap = liveCount !== null ? liveCount - stats.failures : null
  if (freshnessGap !== null && freshnessGap < 0) {
    enrichmentWarnings.push(
      `database-explore live count (${liveCount}) is lower than snapshot count (${stats.failures}).`,
    )
  }

  deps.signal?.throwIfAborted()
  return {
    stats,
    statsSource: 'json',
    staticSnapshotDate,
    liveCount,
    freshnessGap,
    smallSampleWarning: stats.failures < SMALL_SAMPLE_THRESHOLD,
    globalCanonicalTotal,
    globalBaseline,
    playbook: parsePlaybook(article.foundersPlaybook),
    relatedTypes: parseRelatedTypes(article.relatedTypes),
    enrichmentWarnings,
  }
}
