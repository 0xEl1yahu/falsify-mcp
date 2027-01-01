import type { SupportingSource } from '../schema/validate.ts'

const HTTP_URL_RE = /^https?:\/\/[^\s/?#]+(?:[/?#][^\s]*)?$/

export interface TemporalLeakageResult {
  leaked: boolean
  postCutoffIds: string[]
  outcomeRevealingIds: string[]
  unknownIds: string[]
}

function hasControlOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || code === 0x5c) {
      return true
    }
  }
  return false
}

export function isValidHttpUrl(value: string): boolean {
  if (hasControlOrBackslash(value)) return false
  if (!HTTP_URL_RE.test(value)) return false
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  return (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    parsed.hostname.trim().length > 0 &&
    parsed.hostname !== '.' &&
    parsed.hostname !== '..'
  )
}

export function filterBacktestSources(sources: SupportingSource[]): SupportingSource[] {
  return sources.filter(
    (source) => source.available_at_cutoff === true && source.reveals_outcome === false,
  )
}

function groupSourcesById(sources: SupportingSource[]): Map<string, SupportingSource[]> {
  const byId = new Map<string, SupportingSource[]>()
  for (const source of sources) {
    const existing = byId.get(source.id)
    if (existing !== undefined) {
      existing.push(source)
    } else {
      byId.set(source.id, [source])
    }
  }
  return byId
}

export function checkTemporalLeakage(
  citedSourceIds: string[],
  sources: SupportingSource[],
): TemporalLeakageResult {
  const sourcesById = groupSourcesById(sources)

  const postCutoffSeen = new Set<string>()
  const outcomeRevealingSeen = new Set<string>()
  const unknownSeen = new Set<string>()

  const postCutoffIds: string[] = []
  const outcomeRevealingIds: string[] = []
  const unknownIds: string[] = []

  for (const id of citedSourceIds) {
    const entries = sourcesById.get(id)
    if (entries === undefined || entries.length === 0) {
      if (!unknownSeen.has(id)) {
        unknownSeen.add(id)
        unknownIds.push(id)
      }
      continue
    }
    if (entries.some((source) => source.available_at_cutoff === false) && !postCutoffSeen.has(id)) {
      postCutoffSeen.add(id)
      postCutoffIds.push(id)
    }
    if (
      entries.some((source) => source.reveals_outcome === true) &&
      !outcomeRevealingSeen.has(id)
    ) {
      outcomeRevealingSeen.add(id)
      outcomeRevealingIds.push(id)
    }
  }

  return {
    leaked: postCutoffIds.length > 0 || outcomeRevealingIds.length > 0 || unknownIds.length > 0,
    postCutoffIds,
    outcomeRevealingIds,
    unknownIds,
  }
}

export function citationValidity(
  citedSourceIds: string[],
  sources: SupportingSource[],
): number | null {
  if (citedSourceIds.length === 0) return null

  const sourcesById = groupSourcesById(sources)

  let validCount = 0
  for (const id of citedSourceIds) {
    const entries = sourcesById.get(id)
    if (
      entries !== undefined &&
      entries.length > 0 &&
      entries.every((source) => isValidHttpUrl(source.url))
    ) {
      validCount += 1
    }
  }

  return validCount / citedSourceIds.length
}
