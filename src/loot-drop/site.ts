import { CAUSES } from '../domain/types.ts'
import type { CategoryStats, Cause, HttpReader } from '../domain/types.ts'

export const origin = 'https://www.loot-drop.io'
const maxResponse = 4_000_000
const categoryCacheTtlMs = 15 * 60 * 1000
const categoryCache = new Map<string, { stats: CategoryStats; expiresAt: number }>()
const inFlightCategories = new Map<string, Promise<CategoryStats>>()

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

export function htmlText(html: string) {
  return decode(
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
      .replace(
        /<\/?(?:p|div|h[1-6]|li|tr|td|section|header|footer|main|article|br|span)\b[^>]*>/gi,
        '\n',
      )
      .replace(/<[^>]+>/g, ''),
  )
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
  const failures = text.match(/([\d,]+)\s+failures\b/i)?.[1]
  if (!failures) throw Error('Missing category data')
  const shares: Partial<Record<Cause, number>> = {}
  for (const row of text.matchAll(/^(.+?)\s+(\d+(?:\.\d+)?)\s*%/gm)) {
    const cause = CAUSES.find((c) => c.toLowerCase() === row[1].trim().toLowerCase())
    if (!cause) continue
    if (cause in shares) throw Error('Duplicate failure cause: ' + cause)
    shares[cause] = Number(row[2])
  }
  return {
    url,
    failures: Number(failures.replaceAll(',', '')),
    sharesPercent: shares,
    capital: text.match(/(\$[\d.,]+[KMB]?)\s+capital burned/i)?.[1] || null,
    averageYears: text.match(/([\d.]+)\s*yr\s+avg lifespan/i)?.[1] || null,
  }
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err))

export function httpReader(fetcher: typeof fetch = fetch): HttpReader {
  return async (url) => {
    if (!sameSite(url)) throw Error('Only Loot Drop URLs are allowed')
    let res
    try {
      res = await fetcher(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(12000),
        headers: { accept: 'text/html, application/xml, text/xml, text/plain' },
      })
    } catch (e) {
      throw Error('Loot Drop HTTP request failed: ' + errorMessage(e), { cause: e })
    }
    if (!res.ok) throw Error('Loot Drop HTTP ' + res.status)
    if (!res.body) throw Error('Empty HTTP response')
    let size = 0
    const decoder = new TextDecoder()
    let html = ''
    const reader = res.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxResponse) {
          await reader.cancel()
          throw Error('HTTP response exceeded size limit')
        }
        html += decoder.decode(value, { stream: true })
      }
    } finally {
      reader.releaseLock()
    }
    return html + decoder.decode()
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
  categoryCache.clear()
  inFlightCategories.clear()
}

export async function readCategory(
  category: string,
  get?: HttpReader,
  useCache = !get,
): Promise<CategoryStats> {
  const url = categoryUrl(category)
  if (useCache) {
    const cached = categoryCache.get(url)
    if (cached && cached.expiresAt > Date.now()) return cached.stats
    const pending = inFlightCategories.get(url)
    if (pending) return pending
  }
  const load = (async () => {
    const stats = parseStats(htmlText(await (get ?? httpReader())(url)), url)
    if (useCache) categoryCache.set(url, { stats, expiresAt: Date.now() + categoryCacheTtlMs })
    return stats
  })()
  if (useCache) {
    inFlightCategories.set(url, load)
    try {
      return await load
    } finally {
      inFlightCategories.delete(url)
    }
  }
  return load
}
