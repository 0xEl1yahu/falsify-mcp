import { readCategory } from './site.ts'
import type { CategoryBundle, CategoryReader, GlobalBaseline } from './types.ts'

export interface SiteJsonDeps {
  fetcher?: typeof fetch
  htmlReader?: CategoryReader
  useCache?: boolean
  softTimeoutMs?: number
  primaryTimeoutMs?: number
}

export function clearSiteJsonCache(): void {}

export function parseCanonicalGlobalBaseline(_topCauses: unknown): {
  baseline: GlobalBaseline
  canonicalTotal: number
  droppedCount: number
} {
  return { baseline: {}, canonicalTotal: 0, droppedCount: 0 }
}

export async function readCategoryBundle(
  category: string,
  deps: SiteJsonDeps = {},
): Promise<CategoryBundle> {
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
    enrichmentWarnings: [],
  }
}
