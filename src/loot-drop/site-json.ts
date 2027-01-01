import { distributionError } from '../domain/scoring.ts'
import {
  createSpanId,
  createTraceId,
  emitSpan,
  getTraceContext,
  isTelemetryEnabled,
  runWithTraceContext,
} from '../domain/telemetry.ts'
import type { SpanAttrs, TelemetryStatus } from '../domain/telemetry.ts'
import {
  SMALL_SAMPLE_THRESHOLD,
  categoryUrl,
  errorMessage,
  httpReader,
  origin,
  readCategoryWithMeta,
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

interface ArticlesFetchResult {
  payload: ArticlesPayload
  cacheHit: boolean
  deduped: boolean
}

type FallbackReasonCode =
  | 'missing_slug'
  | 'invalid_article'
  | 'invalid_stats'
  | 'http_error'
  | 'timeout'
  | 'aborted'
  | 'json_error'

type BundleErrorCode = 'http_error' | 'timeout' | 'aborted' | 'html_fallback_error'

function classifyFallbackReason(err: unknown): FallbackReasonCode {
  if (err && typeof err === 'object') {
    const name = 'name' in err ? String((err as { name?: unknown }).name) : ''
    if (name === 'TimeoutError') return 'timeout'
    if (name === 'AbortError') return 'aborted'
    if ('cause' in err && err.cause && typeof err.cause === 'object') {
      const causeName = 'name' in err.cause ? String((err.cause as { name?: unknown }).name) : ''
      if (causeName === 'TimeoutError') return 'timeout'
      if (causeName === 'AbortError') return 'aborted'
    }
  }
  const msg = errorMessage(err).toLowerCase()
  if (msg.includes('timeout') || msg.includes('timed out')) return 'timeout'
  if (msg.includes('aborted') || msg.includes('cancel')) return 'aborted'
  if (msg.includes('invalid json') || msg.includes('invalid product-type-articles payload')) {
    return 'json_error'
  }
  if (
    msg.includes('loot drop http') ||
    msg.includes('redirect rejected') ||
    msg.includes('empty http response') ||
    msg.includes('exceeded size limit') ||
    msg.includes('json request failed')
  ) {
    return 'http_error'
  }
  return 'json_error'
}

function classifyBundleErrorCode(err: unknown, signal?: AbortSignal): BundleErrorCode {
  if (signal?.aborted) return 'aborted'
  const reason = classifyFallbackReason(err)
  if (reason === 'timeout' || reason === 'aborted' || reason === 'http_error') return reason
  return 'html_fallback_error'
}

async function getArticles(
  fetcher: typeof fetch,
  timeoutMs: number,
  useCache: boolean,
  signal?: AbortSignal,
  onJoinInFlight?: () => void,
): Promise<ArticlesFetchResult> {
  if (useCache) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? Error('Request aborted'))
    }
    if (articlesCache) {
      if (articlesCache.expiresAt > performance.now()) {
        return { payload: articlesCache.value, cacheHit: true, deduped: false }
      }
      articlesCache = null
    }
    if (inFlightArticles) {
      onJoinInFlight?.()
      const payload = await raceWithSignal(inFlightArticles, signal)
      return { payload, cacheHit: false, deduped: true }
    }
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
    const payload = await raceWithSignal(load, signal)
    return { payload, cacheHit: false, deduped: false }
  }
  return { payload: await load, cacheHit: false, deduped: false }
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

function cleanStringList(
  value: unknown,
  limit: number,
  maxLen = MAX_ITEM_LENGTH,
  onTruncate?: () => void,
): string[] {
  if (!Array.isArray(value)) return []
  const nonEmpty: string[] = []
  let itemTruncated = false
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed) continue
    if (nonEmpty.length >= limit) {
      onTruncate?.()
      if (itemTruncated) onTruncate?.()
      return nonEmpty
    }
    if (trimmed.length > maxLen) itemTruncated = true
    nonEmpty.push(trimmed.slice(0, maxLen))
  }
  if (itemTruncated) onTruncate?.()
  return nonEmpty
}

function parsePlaybook(raw: unknown, onTruncate?: () => void): Playbook | null {
  if (!isRecord(raw)) return null
  const redFlags = cleanStringList(raw.redFlags, 4, MAX_ITEM_LENGTH, onTruncate)
  const metricsToWatch = cleanStringList(raw.metricsToWatch, 4, MAX_ITEM_LENGTH, onTruncate)
  const keyTakeaways = cleanStringList(raw.keyTakeaways, 3, MAX_ITEM_LENGTH, onTruncate)
  if (!redFlags.length && !metricsToWatch.length && !keyTakeaways.length) return null
  return { redFlags, metricsToWatch, keyTakeaways }
}

function parseRelatedTypes(raw: unknown, onTruncate?: () => void): RelatedType[] {
  if (!Array.isArray(raw)) return []
  const items: RelatedType[] = []
  let listTruncated = false
  let slugTruncated = false
  let reasonTruncated = false
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.slug !== 'string' || typeof entry.reason !== 'string') {
      continue
    }
    const rawSlug = entry.slug.trim()
    const rawReason = entry.reason.trim()
    if (!rawSlug || !rawReason) continue
    if (items.length >= 3) {
      listTruncated = true
      break
    }
    if (rawSlug.length > MAX_SLUG_LENGTH) slugTruncated = true
    if (rawReason.length > MAX_REASON_LENGTH) reasonTruncated = true
    items.push({
      slug: rawSlug.slice(0, MAX_SLUG_LENGTH),
      reason: rawReason.slice(0, MAX_REASON_LENGTH),
    })
  }
  if (listTruncated) onTruncate?.()
  if (slugTruncated) onTruncate?.()
  if (reasonTruncated) onTruncate?.()
  return items
}

function parseAvgLifespan(value: unknown, onTruncate?: () => void): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? String(value) : null
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > MAX_AVG_LIFESPAN_LENGTH) {
    onTruncate?.()
    return null
  }
  if (trimmed.startsWith('-')) return null
  if (/^[+-]?(?:nan|infinity)$/i.test(trimmed)) return null
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
    const num = Number(trimmed)
    return Number.isFinite(num) && num >= 0 ? trimmed : null
  }
  return trimmed
}

function parseArticleStats(
  article: Record<string, unknown>,
  url: string,
  onTruncate?: () => void,
): CategoryStats {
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
  const averageYears = parseAvgLifespan(meta.avgLifespan, onTruncate)
  const stats: CategoryStats = { url, failures: meta.count, sharesPercent, capital, averageYears }
  const issue = distributionError(stats)
  if (issue) throw Error(issue)
  return stats
}

interface BundleSpanReporter {
  setAttrs(attrs: SpanAttrs): void
  setStatus(status: TelemetryStatus): void
}

async function runFallbackWithSpan(
  category: string,
  deps: SiteJsonDeps,
  fetcher: typeof fetch,
  useCache: boolean,
  reasonCode: FallbackReasonCode,
  emitTelemetry: boolean,
): Promise<{ stats: CategoryStats; cacheHit: boolean; deduped: boolean }> {
  const execute = async () =>
    deps.htmlReader
      ? { stats: await deps.htmlReader(category), cacheHit: false, deduped: false }
      : await readCategoryWithMeta(
          category,
          deps.fetcher ? httpReader(fetcher, useCache ? undefined : deps.signal) : undefined,
          useCache,
          deps.signal,
        )

  if (!emitTelemetry) return execute()

  const parentCtx = getTraceContext()
  const traceId = parentCtx?.traceId ?? createTraceId()
  const parentSpanId = parentCtx?.parentSpanId ?? null
  const iface = parentCtx?.interface ?? 'rest'
  const spanId = createSpanId()
  const start = performance.now()
  const attrs: SpanAttrs = { reasonCode }
  let status: TelemetryStatus = 'ok'
  let spanError: { name: string; code: string } | undefined

  try {
    const readMeta = await runWithTraceContext(
      { traceId, parentSpanId: spanId, interface: iface },
      execute,
    )
    attrs.cacheHit = readMeta.cacheHit
    attrs.deduped = readMeta.deduped
    return readMeta
  } catch (err) {
    status = 'error'
    spanError = { name: 'Error', code: classifyBundleErrorCode(err, deps.signal) }
    throw err
  } finally {
    emitSpan({
      traceId,
      spanId,
      parentSpanId,
      durationMs: performance.now() - start,
      interface: iface,
      op: 'lootdrop.html_fallback',
      status,
      attrs,
      error: spanError,
    })
  }
}

async function readCategoryBundleImpl(
  category: string,
  url: string,
  slug: string,
  deps: SiteJsonDeps,
  span?: BundleSpanReporter,
): Promise<CategoryBundle> {
  const fetcher = deps.fetcher ?? fetch
  const useCache = deps.useCache ?? !deps.fetcher
  const primaryTimeoutMs = deps.primaryTimeoutMs ?? DEFAULT_PRIMARY_TIMEOUT_MS
  const softTimeoutMs = deps.softTimeoutMs ?? DEFAULT_SOFT_TIMEOUT_MS
  const initialExploreName = category.trim()
  const deferExplore = initialExploreName.toLowerCase() === slug
  const bundleGeneration = cacheGeneration
  let cacheHit = false
  let deduped = false
  let truncatedFieldCount = 0
  const onTruncate = span
    ? () => {
        truncatedFieldCount += 1
      }
    : undefined

  const articlesPromise = getArticles(
    fetcher,
    primaryTimeoutMs,
    useCache,
    deps.signal,
    span
      ? () => {
          deduped = true
        }
      : undefined,
  )
  const dbStatsPromise = getDatabaseStats(fetcher, softTimeoutMs, useCache, deps.signal)
  dbStatsPromise.catch(() => {})
  const explorePromise = deferExplore
    ? null
    : getExploreCount(initialExploreName, fetcher, softTimeoutMs, useCache, deps.signal)
  explorePromise?.catch(() => {})

  const [articlesResult] = await Promise.allSettled([articlesPromise])
  deps.signal?.throwIfAborted()

  const fallback = async (
    reason: string,
    reasonCode: FallbackReasonCode,
  ): Promise<CategoryBundle> => {
    deps.signal?.throwIfAborted()
    const { stats } = await runFallbackWithSpan(
      category,
      deps,
      fetcher,
      useCache,
      reasonCode,
      Boolean(span),
    )
    deps.signal?.throwIfAborted()
    truncatedFieldCount = 0
    const bundle: CategoryBundle = {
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
    span?.setStatus('partial')
    span?.setAttrs({
      slug,
      statsSource: 'html',
      cacheHit,
      deduped,
      droppedDirtyRows: 0,
      freshnessGap: null,
      smallSampleWarning: bundle.smallSampleWarning,
      softFailureCount: 1,
      truncatedFieldCount: 0,
    })
    return bundle
  }

  if (articlesResult.status === 'rejected') {
    span?.setAttrs({ cacheHit, deduped })
    return fallback(
      errorMessage(articlesResult.reason),
      classifyFallbackReason(articlesResult.reason),
    )
  }

  cacheHit = articlesResult.value.cacheHit
  deduped = articlesResult.value.deduped
  const payload = articlesResult.value.payload
  if (!Object.hasOwn(payload.articles, slug)) {
    return fallback('Missing article for slug: ' + slug, 'missing_slug')
  }
  const article = payload.articles[slug]
  if (!isRecord(article)) {
    return fallback('Invalid article entry for slug: ' + slug, 'invalid_article')
  }

  let stats: CategoryStats
  try {
    stats = parseArticleStats(article, url, onTruncate)
  } catch (e) {
    return fallback(errorMessage(e), 'invalid_stats')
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
  let droppedDirtyRows = 0
  let softFailureCount = 0
  const staticSnapshotDate =
    typeof payload.generatedAt === 'string' && payload.generatedAt.trim()
      ? payload.generatedAt.trim()
      : null

  let globalCanonicalTotal: number | null = null
  let globalBaseline: GlobalBaseline | null = null
  if (dbStatsResult.status === 'fulfilled') {
    const parsed = parseCanonicalGlobalBaseline(dbStatsResult.value.topCauses)
    droppedDirtyRows = parsed.droppedCount
    if (parsed.canonicalTotal > 0) {
      globalCanonicalTotal = parsed.canonicalTotal
      globalBaseline = parsed.baseline
    } else {
      softFailureCount += 1
      enrichmentWarnings.push('database-stats topCauses missing or empty.')
    }
    if (parsed.droppedCount > 0) {
      enrichmentWarnings.push(
        `Dropped ${parsed.droppedCount} non-canonical row(s) from database-stats topCauses.`,
      )
    }
  } else {
    softFailureCount += 1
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
      softFailureCount += 1
      enrichmentWarnings.push('database-explore unavailable: ' + errorMessage(e))
    }
  } else if (exploreResult.status === 'fulfilled') {
    liveCount = exploreResult.value
  } else {
    softFailureCount += 1
    enrichmentWarnings.push('database-explore unavailable: ' + errorMessage(exploreResult.reason))
  }

  const freshnessGap = liveCount !== null ? liveCount - stats.failures : null
  if (freshnessGap !== null && freshnessGap < 0) {
    enrichmentWarnings.push(
      `database-explore live count (${liveCount}) is lower than snapshot count (${stats.failures}).`,
    )
  }

  const playbook = parsePlaybook(article.foundersPlaybook, onTruncate)
  const relatedTypes = parseRelatedTypes(article.relatedTypes, onTruncate)
  deps.signal?.throwIfAborted()
  const bundle: CategoryBundle = {
    stats,
    statsSource: 'json',
    staticSnapshotDate,
    liveCount,
    freshnessGap,
    smallSampleWarning: stats.failures < SMALL_SAMPLE_THRESHOLD,
    globalCanonicalTotal,
    globalBaseline,
    playbook,
    relatedTypes,
    enrichmentWarnings,
  }
  span?.setStatus(enrichmentWarnings.length > 0 ? 'partial' : 'ok')
  span?.setAttrs({
    slug,
    statsSource: 'json',
    cacheHit,
    deduped,
    droppedDirtyRows,
    freshnessGap,
    smallSampleWarning: bundle.smallSampleWarning,
    softFailureCount,
    truncatedFieldCount,
  })
  return bundle
}

export async function readCategoryBundle(
  category: string,
  deps: SiteJsonDeps = {},
): Promise<CategoryBundle> {
  deps.signal?.throwIfAborted()
  const url = categoryUrl(category)
  const slug = url.slice((origin + '/deep-dive/').length)
  if (!isTelemetryEnabled()) {
    return readCategoryBundleImpl(category, url, slug, deps)
  }

  const parentCtx = getTraceContext()
  const traceId = parentCtx?.traceId ?? createTraceId()
  const parentSpanId = parentCtx?.parentSpanId ?? null
  const iface = parentCtx?.interface ?? 'rest'
  const spanId = createSpanId()
  const start = performance.now()
  const attrs: SpanAttrs = { slug }
  let status: TelemetryStatus = 'ok'
  let spanError: { name: string; code: string } | undefined

  const reporter: BundleSpanReporter = {
    setAttrs(next) {
      Object.assign(attrs, next)
    },
    setStatus(next) {
      status = next
    },
  }

  try {
    return await runWithTraceContext({ traceId, parentSpanId: spanId, interface: iface }, () =>
      readCategoryBundleImpl(category, url, slug, deps, reporter),
    )
  } catch (err) {
    status = 'error'
    spanError = { name: 'Error', code: classifyBundleErrorCode(err, deps.signal) }
    throw err
  } finally {
    emitSpan({
      traceId,
      spanId,
      parentSpanId,
      durationMs: performance.now() - start,
      interface: iface,
      op: 'lootdrop.bundle',
      status,
      attrs,
      error: spanError,
    })
  }
}
