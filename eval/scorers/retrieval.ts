import { normalizeEntityName } from '../schema/validate.ts'

export interface RetrievalCaseScore {
  k: number
  predictedCount: number
  relevantCount: number
  hits: number
  precisionAtK: number | null
  recallAtK: number | null
  ndcgAtK: number | null
  strictRelevantCount: number | null
  strictHits: number | null
  strictPrecisionAtK: number | null
  strictRecallAtK: number | null
}

function assertValidK(k: number): void {
  if (!Number.isInteger(k) || k <= 0) {
    throw new RangeError(`k must be a positive integer, got ${String(k)}`)
  }
}

function assertValidRelevanceScore(entity: string, score: number): void {
  if (!Number.isFinite(score) || score < 0) {
    throw new RangeError(
      `Relevance score for '${entity}' must be a finite non-negative number, got ${String(score)}`,
    )
  }
}

function deduplicateNormalized(entities: readonly string[]): string[] {
  const seen = new Set<string>()
  const unique: string[] = []

  for (const raw of entities) {
    const normalized = normalizeEntityName(raw)
    if (normalized.length === 0 || seen.has(normalized)) continue
    seen.add(normalized)
    unique.push(normalized)
  }

  return unique
}

function normalizeRelevanceMap(relevanceByEntity: Record<string, number>): Map<string, number> {
  const normalized = new Map<string, number>()

  for (const [rawEntity, score] of Object.entries(relevanceByEntity)) {
    assertValidRelevanceScore(rawEntity, score)
    const key = normalizeEntityName(rawEntity)
    if (key.length === 0) continue
    const existing = normalized.get(key)
    normalized.set(key, existing === undefined ? score : Math.max(existing, score))
  }

  return normalized
}

function dcgGain(relevance: number, rankIndex: number): number {
  if (relevance === 0) return 0
  const gain = (2 ** relevance - 1) / Math.log2(rankIndex + 2)
  if (!Number.isFinite(gain)) {
    throw new RangeError(`Non-finite DCG gain produced for relevance score ${String(relevance)}`)
  }
  return gain
}

function countHits(topK: readonly string[], relevantSet: ReadonlySet<string>): number {
  let hits = 0
  for (const entity of topK) {
    if (relevantSet.has(entity)) hits += 1
  }
  return hits
}

export function precisionAtK(predicted: string[], relevant: string[], k = 5): number | null {
  assertValidK(k)
  const relevantSet = new Set(deduplicateNormalized(relevant))
  if (relevantSet.size === 0) return null

  const topK = deduplicateNormalized(predicted).slice(0, k)
  return countHits(topK, relevantSet) / k
}

export function recallAtK(predicted: string[], relevant: string[], k = 5): number | null {
  assertValidK(k)
  const relevantSet = new Set(deduplicateNormalized(relevant))
  if (relevantSet.size === 0) return null

  const topK = deduplicateNormalized(predicted).slice(0, k)
  return countHits(topK, relevantSet) / relevantSet.size
}

export function ndcgAtK(
  predicted: string[],
  relevanceByEntity: Record<string, number>,
  k = 5,
): number | null {
  assertValidK(k)
  const relevanceMap = normalizeRelevanceMap(relevanceByEntity)

  const idealGrades = [...relevanceMap.values()]
    .filter((grade) => grade > 0)
    .sort((a, b) => b - a)
    .slice(0, k)

  let idcg = 0
  for (let i = 0; i < idealGrades.length; i += 1) {
    idcg += dcgGain(idealGrades[i], i)
  }
  if (!Number.isFinite(idcg)) {
    throw new RangeError(`Non-finite IDCG@${k} produced: ${String(idcg)}`)
  }

  if (idcg === 0) return null

  const topK = deduplicateNormalized(predicted).slice(0, k)
  let dcg = 0
  for (let i = 0; i < topK.length; i += 1) {
    const grade = relevanceMap.get(topK[i]) ?? 0
    dcg += dcgGain(grade, i)
  }
  if (!Number.isFinite(dcg)) {
    throw new RangeError(`Non-finite DCG@${k} produced: ${String(dcg)}`)
  }

  const score = dcg / idcg
  if (!Number.isFinite(score)) {
    throw new RangeError(`Non-finite nDCG@${k} score produced: ${String(score)}`)
  }
  return score
}

export function scoreRetrievalCase(
  predicted: string[],
  relevant: string[],
  relevanceByEntity?: Record<string, number>,
  k = 5,
): RetrievalCaseScore {
  assertValidK(k)
  const normalizedPredicted = deduplicateNormalized(predicted)
  const topK = normalizedPredicted.slice(0, k)
  const normalizedRelevant = deduplicateNormalized(relevant)
  const relevantSet = new Set(normalizedRelevant)
  const hits = countHits(topK, relevantSet)

  const binaryPrecision = relevantSet.size === 0 ? null : hits / k
  const binaryRecall = relevantSet.size === 0 ? null : hits / relevantSet.size

  const effectiveRelevance: Record<string, number> =
    relevanceByEntity ?? Object.fromEntries(normalizedRelevant.map((entity) => [entity, 1]))
  const ndcg = ndcgAtK(predicted, effectiveRelevance, k)

  if (relevanceByEntity === undefined) {
    return {
      k,
      predictedCount: normalizedPredicted.length,
      relevantCount: relevantSet.size,
      hits,
      precisionAtK: binaryPrecision,
      recallAtK: binaryRecall,
      ndcgAtK: ndcg,
      strictRelevantCount: null,
      strictHits: null,
      strictPrecisionAtK: null,
      strictRecallAtK: null,
    }
  }

  const relevanceMap = normalizeRelevanceMap(relevanceByEntity)
  const strictRelevantSet = new Set<string>()
  for (const [entity, grade] of relevanceMap.entries()) {
    if (grade >= 2) strictRelevantSet.add(entity)
  }
  const strictHits = countHits(topK, strictRelevantSet)

  return {
    k,
    predictedCount: normalizedPredicted.length,
    relevantCount: relevantSet.size,
    hits,
    precisionAtK: binaryPrecision,
    recallAtK: binaryRecall,
    ndcgAtK: ndcg,
    strictRelevantCount: strictRelevantSet.size,
    strictHits,
    strictPrecisionAtK: strictRelevantSet.size === 0 ? null : strictHits / k,
    strictRecallAtK: strictRelevantSet.size === 0 ? null : strictHits / strictRelevantSet.size,
  }
}
