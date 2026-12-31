import { distributionError } from '../domain/scoring.ts'
import { categoryUrl, errorMessage, origin, readCategory } from './site.ts'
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
const MAX_RESPONSE_BYTES = 4_000_000
const MAX_REASON_LENGTH = 240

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

export interface SiteJsonDeps {
  fetcher?: typeof fetch
  htmlReader?: CategoryReader
  useCache?: boolean
  softTimeoutMs?: number
  primaryTimeoutMs?: number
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

export async function fetchSiteJson(
  url: string,
  timeoutMs: number,
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  const safeUrl = sameSite(url)
  if (!safeUrl) throw Error('Only Loot Drop URLs are allowed')
  let res: Response
  try {
    res = await fetcher(safeUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' },
    })
  } catch (e) {
    throw Error('Loot Drop JSON request failed: ' + errorMessage(e), { cause: e })
  }
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    throw Error('Loot Drop redirect rejected: HTTP ' + res.status)
  }
  if (!res.ok) throw Error('Loot Drop HTTP ' + res.status)
  if (!res.body) throw Error('Empty HTTP response')
  let size = 0
  const decoder = new TextDecoder()
  let text = ''
  const reader = res.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw Error('HTTP response exceeded size limit')
      }
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
  text += decoder.decode()
  try {
    return JSON.parse(text) as unknown
  } catch (e) {
    throw Error('Invalid JSON from Loot Drop: ' + errorMessage(e), { cause: e })
  }
}

export function clearSiteJsonCache(): void {
  articlesCache = null
  databaseStatsCache = null
  exploreCache.clear()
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
  const baseline: GlobalBaseline = {}
  for (const [cause, count] of counts) {
    baseline[cause] = {
      count,
      sharePercent: canonicalTotal > 0 ? Math.round((count / canonicalTotal) * 10000) / 100 : 0,
    }
  }
  return { baseline, canonicalTotal, droppedCount }
}

async function getArticles(
  fetcher: typeof fetch,
  timeoutMs: number,
  useCache: boolean,
): Promise<ArticlesPayload> {
  if (useCache && articlesCache && articlesCache.expiresAt > Date.now()) {
    return articlesCache.value
  }
  const raw = await fetchSiteJson(ARTICLES_URL, timeoutMs, fetcher)
  if (!isRecord(raw) || !isRecord(raw.articles)) {
    throw Error('Invalid product-type-articles payload')
  }
  const payload: ArticlesPayload = { generatedAt: raw.generatedAt, articles: raw.articles }
  if (useCache) articlesCache = { value: payload, expiresAt: Date.now() + CACHE_TTL_MS }
  return payload
}

async function getDatabaseStats(
  fetcher: typeof fetch,
  timeoutMs: number,
  useCache: boolean,
): Promise<DatabaseStatsPayload> {
  if (useCache && databaseStatsCache && databaseStatsCache.expiresAt > Date.now()) {
    return databaseStatsCache.value
  }
  const raw = await fetchSiteJson(DATABASE_STATS_URL, timeoutMs, fetcher)
  if (!isRecord(raw)) throw Error('Invalid database-stats payload')
  // Intentionally ignore marketDistribution (broken upstream: all zeros).
  const payload: DatabaseStatsPayload = { topCauses: raw.topCauses }
  if (useCache) databaseStatsCache = { value: payload, expiresAt: Date.now() + CACHE_TTL_MS }
  return payload
}

async function getExploreCount(
  name: string,
  fetcher: typeof fetch,
  timeoutMs: number,
  useCache: boolean,
): Promise<number> {
  const key = name.trim()
  if (useCache) {
    const cached = exploreCache.get(key)
    if (cached && cached.expiresAt > Date.now()) return cached.value
  }
  const url = `${DATABASE_EXPLORE_URL}?productType=${encodeURIComponent(key)}&pageSize=1`
  const raw = await fetchSiteJson(url, timeoutMs, fetcher)
  if (
    !isRecord(raw) ||
    typeof raw.total !== 'number' ||
    !Number.isInteger(raw.total) ||
    raw.total < 0
  ) {
    throw Error('Invalid database-explore total')
  }
  if (useCache) exploreCache.set(key, { value: raw.total, expiresAt: Date.now() + CACHE_TTL_MS })
  return raw.total
}

function cleanStringList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, limit)
}

function parsePlaybook(raw: unknown): Playbook | null {
  if (!isRecord(raw)) return null
  return {
    redFlags: cleanStringList(raw.redFlags, 4),
    metricsToWatch: cleanStringList(raw.metricsToWatch, 4),
    keyTakeaways: cleanStringList(raw.keyTakeaways, 3),
  }
}

function parseRelatedTypes(raw: unknown): RelatedType[] {
  if (!Array.isArray(raw)) return []
  const items: RelatedType[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.slug !== 'string' || typeof entry.reason !== 'string') {
      continue
    }
    const slug = entry.slug.trim()
    const reason = entry.reason.trim().slice(0, MAX_REASON_LENGTH)
    if (!slug) continue
    items.push({ slug, reason })
    if (items.length >= 3) break
  }
  return items
}

function parseArticleStats(article: Record<string, unknown>, url: string): CategoryStats {
  const meta = article.meta
  if (!isRecord(meta)) throw Error('Missing article meta')
  if (typeof meta.count !== 'number' || !Number.isInteger(meta.count) || meta.count <= 0) {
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
  const averageYears =
    meta.avgLifespan !== undefined && meta.avgLifespan !== null && String(meta.avgLifespan).trim()
      ? String(meta.avgLifespan).trim()
      : null
  const stats: CategoryStats = { url, failures: meta.count, sharesPercent, capital, averageYears }
  const issue = distributionError(stats)
  if (issue) throw Error(issue)
  return stats
}

export async function readCategoryBundle(
  category: string,
  deps: SiteJsonDeps = {},
): Promise<CategoryBundle> {
  const url = categoryUrl(category)
  const slug = url.slice((origin + '/deep-dive/').length)
  const fetcher = deps.fetcher ?? fetch
  const useCache = deps.useCache ?? !deps.fetcher
  const primaryTimeoutMs = deps.primaryTimeoutMs ?? DEFAULT_PRIMARY_TIMEOUT_MS
  const softTimeoutMs = deps.softTimeoutMs ?? DEFAULT_SOFT_TIMEOUT_MS
  const initialExploreName = category.trim()

  const [articlesResult, dbStatsResult, exploreResult] = await Promise.allSettled([
    getArticles(fetcher, primaryTimeoutMs, useCache),
    getDatabaseStats(fetcher, softTimeoutMs, useCache),
    getExploreCount(initialExploreName, fetcher, softTimeoutMs, useCache),
  ])

  const fallback = async (reason: string): Promise<CategoryBundle> => {
    const stats = await (deps.htmlReader ?? readCategory)(category)
    return {
      stats,
      statsSource: 'html',
      staticSnapshotDate: null,
      liveCount: null,
      freshnessGap: null,
      smallSampleWarning: stats.failures < 40,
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
  const metaName =
    isRecord(article.meta) && typeof article.meta.name === 'string' ? article.meta.name.trim() : ''
  if (metaName && metaName.toLowerCase() !== initialExploreName.toLowerCase()) {
    try {
      liveCount = await getExploreCount(metaName, fetcher, softTimeoutMs, useCache)
    } catch (e) {
      enrichmentWarnings.push('database-explore unavailable: ' + errorMessage(e))
    }
  } else if (exploreResult.status === 'fulfilled') {
    liveCount = exploreResult.value
  } else {
    enrichmentWarnings.push('database-explore unavailable: ' + errorMessage(exploreResult.reason))
  }

  const freshnessGap = liveCount !== null ? liveCount - stats.failures : null

  return {
    stats,
    statsSource: 'json',
    staticSnapshotDate,
    liveCount,
    freshnessGap,
    smallSampleWarning: stats.failures < 40,
    globalCanonicalTotal,
    globalBaseline,
    playbook: parsePlaybook(article.foundersPlaybook),
    relatedTypes: parseRelatedTypes(article.relatedTypes),
    enrichmentWarnings,
  }
}
