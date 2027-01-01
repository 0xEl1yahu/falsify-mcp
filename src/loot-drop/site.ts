import { CAUSES } from '../domain/types.ts'
import type { CategoryStats, Cause, HttpReader } from '../domain/types.ts'

export const origin = 'https://www.loot-drop.io'
export const SMALL_SAMPLE_THRESHOLD = 40
const maxResponse = 4_000_000
const categoryCacheTtlMs = 15 * 60 * 1000
const MAX_CACHE_ENTRIES = 256
const categoryCache = new Map<string, { stats: CategoryStats; expiresAt: number }>()
const inFlightCategories = new Map<string, Promise<CategoryStats>>()
let categoryCacheGeneration = 0
const canonicalCauseMap = new Map<string, Cause>(CAUSES.map((c) => [c.toLowerCase(), c]))
const BLOCK_TAGS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'tr',
  'td',
  'section',
  'header',
  'footer',
  'main',
  'article',
  'br',
  'span',
])
const SKIP_TAGS = new Set(['script', 'style', 'noscript'])

const decode = (s: string) =>
  s.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, k) => {
    const table: Record<string, string> = {
      amp: '&',
      lt: '<',
      gt: '>',
      quot: '"',
      apos: "'",
      nbsp: ' ',
    }
    if (k[0] !== '#') return table[k.toLowerCase()] ?? m
    const n = k[1].toLowerCase() === 'x' ? parseInt(k.slice(2), 16) : Number(k.slice(1))
    return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m
  })

function isTagNameChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 45
  )
}

function findClosingTagEnd(html: string, tagName: string, from: number): number {
  const needle = '</' + tagName
  const nLen = needle.length
  const hLen = html.length
  for (let i = from; i <= hLen - nLen - 1; i++) {
    if (html.charCodeAt(i) !== 60 || html.charCodeAt(i + 1) !== 47) continue
    let match = true
    for (let j = 2; j < nLen; j++) {
      const ch = html.charCodeAt(i + j)
      const lowerCh = ch >= 65 && ch <= 90 ? ch + 32 : ch
      if (lowerCh !== needle.charCodeAt(j)) {
        match = false
        break
      }
    }
    if (!match) continue
    let cursor = i + nLen
    while (cursor < hLen) {
      const c = html.charCodeAt(cursor)
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12) cursor++
      else break
    }
    if (cursor < hLen && html.charCodeAt(cursor) === 62) return cursor + 1
  }
  return -1
}

function scanTag(
  html: string,
  lt: number,
  trackQuotes: boolean,
): { kind: 'tag'; gt: number } | { kind: 'literal'; nextLt: number } | { kind: 'unclosed' } {
  let quote: 34 | 39 | 0 = 0
  let afterEquals = false
  for (let j = lt + 1; j < html.length; j++) {
    const ch = html.charCodeAt(j)
    if (quote !== 0) {
      if (ch === quote) quote = 0
      continue
    }
    if (trackQuotes && afterEquals && (ch === 34 || ch === 39)) {
      quote = ch
      afterEquals = false
      continue
    }
    if (ch === 60) return { kind: 'literal', nextLt: j }
    if (ch === 62) return { kind: 'tag', gt: j }
    if (trackQuotes) {
      if (ch === 61) afterEquals = true
      else if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13 && ch !== 12) afterEquals = false
    }
  }
  return { kind: 'unclosed' }
}

export function htmlText(html: string) {
  const out: string[] = []
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt === -1) {
      out.push(html.slice(i))
      break
    }
    if (lt > i) out.push(html.slice(i, lt))
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4)
      if (endComment === -1) break
      i = endComment + 3
      continue
    }
    const nextCode = lt + 1 < html.length ? html.charCodeAt(lt + 1) : 0
    const trackQuotes = isTagNameChar(nextCode) || nextCode === 47
    const scanned = scanTag(html, lt, trackQuotes)
    if (scanned.kind === 'literal') {
      out.push(html.slice(lt, scanned.nextLt))
      i = scanned.nextLt
      continue
    }
    if (scanned.kind === 'unclosed') {
      const nameStart = lt + 1
      let nameEnd = nameStart
      while (nameEnd < html.length && isTagNameChar(html.charCodeAt(nameEnd))) nameEnd++
      const unclosedTag = html.slice(nameStart, nameEnd).toLowerCase()
      const nextChar = nameEnd < html.length ? html[nameEnd] : ''
      const hasBoundary =
        nextChar === '' || nextChar === '/' || nextChar === ' ' || /\s/.test(nextChar)
      if (hasBoundary && SKIP_TAGS.has(unclosedTag)) break
      out.push(html.slice(lt))
      break
    }
    const gt = scanned.gt
    let nameStart = lt + 1
    const isClosing = html[nameStart] === '/'
    if (isClosing) nameStart++
    let nameEnd = nameStart
    while (nameEnd < gt && isTagNameChar(html.charCodeAt(nameEnd))) nameEnd++
    const tagName = html.slice(nameStart, nameEnd).toLowerCase()
    const nextChar = nameEnd < gt ? html[nameEnd] : '>'
    const hasBoundary =
      nextChar === '>' || nextChar === '/' || nextChar === ' ' || /\s/.test(nextChar)
    if (!isClosing && hasBoundary && SKIP_TAGS.has(tagName)) {
      const end = findClosingTagEnd(html, tagName, gt + 1)
      if (end === -1) break
      i = end
      continue
    }
    if (hasBoundary && BLOCK_TAGS.has(tagName)) out.push('\n')
    i = gt + 1
  }
  return decode(out.join(''))
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('\n')
}

function sameSite(value: string, base = origin) {
  try {
    const u = new URL(value, base)
    return u.origin === origin && !u.username && !u.password ? u.href : null
  } catch {
    return null
  }
}

export function parseStats(text: string, url: string): CategoryStats {
  const failureMatch = text.match(/(?:^|[^\w.,-])([1-9]\d{0,2}(?:,\d{3})+|\d+)\s+failures\b/i)?.[1]
  const failureCount = failureMatch ? Number(failureMatch.replaceAll(',', '')) : NaN
  if (!Number.isSafeInteger(failureCount) || failureCount <= 0) {
    throw Error('Missing category data')
  }
  const shares: Partial<Record<Cause, number>> = {}
  for (const rawLine of text.split('\n')) {
    if (!rawLine.includes('%')) continue
    const line = rawLine.trim()
    const row = line.match(/^([a-z/ ]{1,32}?)\s+(-?\d+(?:\.\d+)?)\s*%/i)
    if (!row) continue
    const cause = canonicalCauseMap.get(row[1].trim().toLowerCase())
    if (!cause) continue
    if (cause in shares) throw Error('Duplicate failure cause: ' + cause)
    shares[cause] = Number(row[2])
  }
  return {
    url,
    failures: failureCount,
    sharesPercent: shares,
    capital:
      text.match(
        /(?:^|[^\w.-])(\$(?:[1-9]\d{0,2}(?:,\d{3})+|\d+)(?:\.\d+)?[KMB]?)\s+capital burned/i,
      )?.[1] || null,
    averageYears: text.match(/(?:^|[^\w.,-])(\d+(?:\.\d+)?)\s*yr\s+avg lifespan/i)?.[1] || null,
  }
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err))

export function httpReader(fetcher: typeof fetch = fetch, signal?: AbortSignal): HttpReader {
  return async (url) => {
    if (!sameSite(url)) throw Error('Only Loot Drop URLs are allowed')
    const timeoutSignal = AbortSignal.timeout(12000)
    const requestSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal
    let res
    try {
      res = await fetcher(url, {
        redirect: 'manual',
        signal: requestSignal,
        headers: { accept: 'text/html, application/xml, text/xml, text/plain' },
      })
    } catch (e) {
      throw Error('Loot Drop HTTP request failed: ' + errorMessage(e), { cause: e })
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
    let html = ''
    const reader = res.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxResponse) {
          await reader.cancel().catch(() => {})
          throw Error('HTTP response exceeded size limit')
        }
        html += decoder.decode(value, { stream: true })
      }
      return html + decoder.decode()
    } catch (e) {
      await reader.cancel().catch(() => {})
      throw e
    } finally {
      reader.releaseLock()
    }
  }
}

export function categoryUrl(category: string) {
  const slug = category
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  if (!slug) throw Error('Invalid product category')
  return origin + '/deep-dive/' + slug
}

export function clearCategoryCache() {
  categoryCacheGeneration += 1
  categoryCache.clear()
  inFlightCategories.clear()
}

function setCategoryCache(url: string, stats: CategoryStats, now: number) {
  if (categoryCache.has(url)) categoryCache.delete(url)
  if (categoryCache.size >= MAX_CACHE_ENTRIES) {
    for (const [key, entry] of categoryCache) {
      if (entry.expiresAt <= now) categoryCache.delete(key)
    }
    while (categoryCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = categoryCache.keys().next().value
      if (oldest === undefined) break
      categoryCache.delete(oldest)
    }
  }
  categoryCache.set(url, { stats, expiresAt: now + categoryCacheTtlMs })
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

export interface CategoryReadMeta {
  stats: CategoryStats
  cacheHit: boolean
  deduped: boolean
}

export async function readCategoryWithMeta(
  category: string,
  get?: HttpReader,
  useCache = !get,
  signal?: AbortSignal,
): Promise<CategoryReadMeta> {
  signal?.throwIfAborted()
  const url = categoryUrl(category)
  if (useCache) {
    const cached = categoryCache.get(url)
    if (cached) {
      if (cached.expiresAt > performance.now()) {
        return { stats: cached.stats, cacheHit: true, deduped: false }
      }
      categoryCache.delete(url)
    }
    const pending = inFlightCategories.get(url)
    if (pending) {
      const stats = await raceWithSignal(pending, signal)
      return { stats, cacheHit: false, deduped: true }
    }
  }
  const generation = categoryCacheGeneration
  const reader = get ?? httpReader(fetch, useCache ? undefined : signal)
  const load = (async () => {
    const rawHtml = await reader(url)
    if (!useCache) signal?.throwIfAborted()
    const stats = parseStats(htmlText(rawHtml), url)
    if (useCache && generation === categoryCacheGeneration) {
      setCategoryCache(url, stats, performance.now())
    }
    return stats
  })()
  if (useCache) {
    inFlightCategories.set(url, load)
    const cleanup = () => {
      if (inFlightCategories.get(url) === load) inFlightCategories.delete(url)
    }
    load.then(cleanup, cleanup)
    const stats = await raceWithSignal(load, signal)
    return { stats, cacheHit: false, deduped: false }
  }
  return { stats: await load, cacheHit: false, deduped: false }
}

export async function readCategory(
  category: string,
  get?: HttpReader,
  useCache = !get,
  signal?: AbortSignal,
): Promise<CategoryStats> {
  return (await readCategoryWithMeta(category, get, useCache, signal)).stats
}
