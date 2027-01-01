import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep, basename } from 'node:path'
import { prebuildRiskIndex } from '../../src/domain/prebuild-scoring.ts'
import { plan } from '../../src/domain/research.ts'
import { PREBUILD_DIMENSIONS } from '../../src/domain/types.ts'
import type {
  CategoryBundle,
  CategoryStats,
  PrebuildAnswers,
  PrebuildDimension,
} from '../../src/domain/types.ts'
import { isValidCalendarDate, normalizeEntityName, validateJsonlFile } from '../schema/validate.ts'
import type { EvalCase, Split, SupportingSource } from '../schema/validate.ts'
import {
  checkTemporalLeakage,
  citationValidityBreakdown,
  filterBacktestSources,
  macroF1,
  scoreRetrievalCase,
  unsupportedAttributionRate,
} from '../scorers/index.ts'
import { assertValidRunId, buildRunMetadata } from './provenance.ts'
import { EXPERIMENT_MATRIX } from './types.ts'
import type {
  BlindedCase,
  ExperimentCaseOutput,
  ExperimentCaseScore,
  ExperimentRunMetrics,
  ExperimentRunOptions,
  ExperimentRunReport,
  ScoringMode,
} from './types.ts'

const SPLIT_FILENAME: Record<Split, string> = {
  dev: 'dev.jsonl',
  held_out: 'held_out.jsonl',
  control: 'controls.jsonl',
}

const round2 = (value: number): number => Math.round(value * 100) / 100
const round4 = (value: number): number => Math.round(value * 10000) / 10000

function isValidRiskLevel(value: unknown): value is 0 | 1 | 2 {
  return value === 0 || value === 1 || value === 2
}

function formatOpaqueCaseRef(index: number): string {
  return `case_${String(index + 1).padStart(3, '0')}`
}

function createBlindedCase(
  evalCase: EvalCase,
  caseRef: string,
  mode: 'backtest' | 'live-search',
  allowedSources: SupportingSource[],
): BlindedCase {
  if (mode === 'backtest') {
    return {
      case_ref: caseRef,
      category: evalCase.category,
      idea_blinded: evalCase.idea_blinded,
      assessment_cutoff: evalCase.assessment_cutoff,
      supporting_sources: allowedSources.map((source) => ({ ...source })),
    }
  }
  return {
    case_ref: caseRef,
    category: evalCase.category,
    idea_blinded: evalCase.idea_blinded,
  }
}

function matchesRawId(text: string, id: string | undefined): boolean {
  if (!id) return false
  const trimmed = id.trim()
  if (trimmed.length < 2) return false
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i').test(text)
}

function textMentionsTarget(text: string, evalCase: EvalCase): boolean {
  if (!text) return false
  const normalizedTarget = normalizeEntityName(evalCase.company)
  if (normalizedTarget.length >= 2) {
    const normalizedText = normalizeEntityName(text)
    if (
      normalizedText === normalizedTarget ||
      ` ${normalizedText} `.includes(` ${normalizedTarget} `)
    ) {
      return true
    }
  }
  if (matchesRawId(text, evalCase.id) || matchesRawId(text, evalCase.legacy_id)) {
    return true
  }
  return false
}

function sanitizeLootDropBundleForBacktest(
  data: CategoryBundle | CategoryStats,
  cutoff: string,
  explicitSnapshotDate?: string,
  explicitSnapshotSha256?: string,
): { data: CategoryBundle | CategoryStats | null; excludedReason: string | null } {
  if (!explicitSnapshotSha256) {
    return {
      data: null,
      excludedReason:
        'Missing verified lootDropSnapshotSha256 required for backtest Loot Drop inclusion.',
    }
  }
  if (isCategoryBundle(data)) {
    if (!data.staticSnapshotDate || !isValidCalendarDate(data.staticSnapshotDate)) {
      return {
        data: null,
        excludedReason:
          'Missing or invalid Loot Drop staticSnapshotDate for backtest cutoff check.',
      }
    }
    if (
      explicitSnapshotDate !== undefined &&
      (!isValidCalendarDate(explicitSnapshotDate) ||
        explicitSnapshotDate !== data.staticSnapshotDate)
    ) {
      return {
        data: null,
        excludedReason: `Loot Drop staticSnapshotDate (${data.staticSnapshotDate}) does not match explicit lootDropSnapshotDate (${explicitSnapshotDate}).`,
      }
    }
    if (data.staticSnapshotDate > cutoff) {
      return {
        data: null,
        excludedReason: `Loot Drop snapshot date (${data.staticSnapshotDate}) is after assessment_cutoff (${cutoff}).`,
      }
    }
    return {
      data: {
        ...data,
        liveCount: null,
        freshnessGap: null,
      },
      excludedReason: null,
    }
  }
  if (!explicitSnapshotDate || !isValidCalendarDate(explicitSnapshotDate)) {
    return {
      data: null,
      excludedReason:
        'Direct CategoryStats lack verified pre-cutoff lootDropSnapshotDate for backtest mode.',
    }
  }
  if (explicitSnapshotDate > cutoff) {
    return {
      data: null,
      excludedReason: `Loot Drop snapshot date (${explicitSnapshotDate}) is after assessment_cutoff (${cutoff}).`,
    }
  }
  return { data, excludedReason: null }
}

function normalizeSourceUrl(raw: string): string {
  const trimmed = raw.trim()
  try {
    const parsed = new URL(trimmed)
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/'
    }
    return parsed.toString()
  } catch {
    return trimmed.replace(/\/+$/, '')
  }
}

function resolveRealPathWithFallback(targetPath: string): string {
  let cursor = resolve(targetPath)
  const missing: string[] = []
  while (!existsSync(cursor)) {
    const parent = dirname(cursor)
    if (parent === cursor) break
    missing.unshift(basename(cursor))
    cursor = parent
  }
  const realAncestor = existsSync(cursor) ? realpathSync(cursor) : cursor
  return missing.length > 0 ? join(realAncestor, ...missing) : realAncestor
}

function assertInsideBaseDir(realDir: string, realBase: string, displayDir: string): void {
  const rel = relative(realBase, realDir)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Refusing to write run directory '${displayDir}' outside baseDir '${realBase}'`)
  }
}

function collectAllCitedSourceIds(
  citedSourceIds: string[],
  predictedCauses: Array<{ source_ids: string[] }>,
): string[] {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const id of citedSourceIds) {
    if (!seen.has(id)) {
      seen.add(id)
      merged.push(id)
    }
  }
  for (const cause of predictedCauses) {
    for (const id of cause.source_ids) {
      if (!seen.has(id)) {
        seen.add(id)
        merged.push(id)
      }
    }
  }
  return merged
}

function meanOrNull(values: Array<number | null>): { mean: number | null; count: number } {
  let sum = 0
  let count = 0
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue
    sum += v
    count += 1
  }
  return {
    mean: count === 0 ? null : round4(sum / count),
    count,
  }
}

function isCategoryBundle(value: CategoryBundle | CategoryStats): value is CategoryBundle {
  return 'stats' in value
}

function extractStats(data: CategoryBundle | CategoryStats | null): CategoryStats | null {
  if (data === null) return null
  return isCategoryBundle(data) ? data.stats : data
}

function computeCaseScore(
  scoringMode: ScoringMode,
  answers: PrebuildAnswers,
  stats: CategoryStats | null,
): ExperimentCaseScore {
  const answered = PREBUILD_DIMENSIONS.filter((dim) => {
    const level = answers[dim]?.level
    return level !== null && level !== undefined
  })
  const answeredDimensions = answered.length

  if (scoringMode === 'none') {
    return {
      scoringMode,
      riskScore: null,
      coveragePercent: null,
      answeredDimensions,
      unweightedScore: null,
      weightedScore: null,
      weightsUsed: null,
      reason: 'Scoring disabled for this experiment.',
    }
  }

  if (scoringMode === 'equal') {
    for (const dim of PREBUILD_DIMENSIONS) {
      const rawLevel = answers[dim]?.level
      if (rawLevel !== undefined && rawLevel !== null && !isValidRiskLevel(rawLevel)) {
        throw new RangeError(
          `Invalid risk level for '${dim}': expected 0, 1, 2, or null, got ${String(rawLevel)}`,
        )
      }
    }
    const answeredSet = new Set<PrebuildDimension>(answered)
    const effectiveWeight = answeredDimensions > 0 ? 1 / answeredDimensions : 0
    const weightsUsed =
      answeredDimensions > 0
        ? (Object.fromEntries(
            PREBUILD_DIMENSIONS.map((dim) => [dim, answeredSet.has(dim) ? effectiveWeight : 0]),
          ) as Record<PrebuildDimension, number>)
        : null
    const unweightedScore =
      answeredDimensions > 0
        ? round2(
            answered.reduce((sum, dim) => sum + ((answers[dim]?.level ?? 0) / 2) * 100, 0) /
              answeredDimensions,
          )
        : null
    const coveragePercent = round2((answeredDimensions / PREBUILD_DIMENSIONS.length) * 100)
    return {
      scoringMode,
      riskScore: unweightedScore,
      coveragePercent,
      answeredDimensions,
      unweightedScore,
      weightedScore: null,
      weightsUsed,
      reason:
        answeredDimensions === 0 ? 'No externally verifiable dimensions were answered.' : null,
    }
  }

  const risk = prebuildRiskIndex(answers, stats)
  return {
    scoringMode,
    riskScore: risk.weighted?.score ?? null,
    coveragePercent: risk.weighted?.coveragePercent ?? null,
    answeredDimensions: risk.answeredDimensions,
    unweightedScore: risk.unweightedScore,
    weightedScore: risk.weighted?.score ?? null,
    weightsUsed: risk.weighted ? { ...risk.weighted.weights } : null,
    reason: risk.reason,
  }
}

function deriveQueries(
  evalCase: EvalCase,
  termsOverride?: string[],
): { queries: string[]; warning?: string } {
  try {
    return {
      queries: plan({
        idea: evalCase.idea_blinded,
        category: evalCase.category,
        terms: termsOverride,
      }).queries,
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      queries: [],
      warning: `plan() failed for '${evalCase.id}': ${msg}`,
    }
  }
}

function sumOrNull(values: Array<number | null>): number | null {
  let sum = 0
  let count = 0
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue
    sum += v
    count += 1
  }
  return count === 0 ? null : round4(sum)
}

function aggregateMetrics(
  results: ExperimentCaseOutput[],
  evalCasesById: Map<string, EvalCase>,
  k: number,
): ExperimentRunMetrics {
  const precision = meanOrNull(results.map((r) => r.retrieval.precisionAtK))
  const recall = meanOrNull(results.map((r) => r.retrieval.recallAtK))
  const ndcg = meanOrNull(results.map((r) => r.retrieval.ndcgAtK))
  const unsupported = meanOrNull(results.map((r) => r.unsupportedAttributionRate))
  const citation = meanOrNull(results.map((r) => r.citationValidity))
  const riskScores = meanOrNull(results.map((r) => r.score.riskScore))
  const latency = meanOrNull(results.map((r) => r.latencyMs))

  const attributionCases = results
    .filter((r) => {
      const outcome = evalCasesById.get(r.caseId)?.outcome
      return outcome === 'dissolved' || outcome === 'shutdown'
    })
    .map((r) => {
      const evalCase = evalCasesById.get(r.caseId)
      return {
        gold: (evalCase?.causes ?? []).map((c) => c.label),
        predicted: r.predictedCauses.map((p) => p.label),
      }
    })
  const f1Result = macroF1(attributionCases)

  let leakageCaseCount = 0
  let postCutoffLeakCount = 0
  let outcomeRevealingLeakCount = 0
  let unknownCitationLeakCount = 0
  let selfMatchLeakCount = 0
  let entityNameLeakCount = 0
  let brokenUrlCount = 0
  let unmatchedSourceCount = 0
  let temporalLeakFailCount = 0
  let outcomeLeakFailCount = 0
  let warningsCount = 0
  let abstainedCount = 0
  let lootDropCallCount = 0
  let lootDropExcludedCount = 0

  for (const r of results) {
    if (r.temporalLeakage.leaked) leakageCaseCount += 1
    postCutoffLeakCount += r.temporalLeakage.postCutoffIds.length
    outcomeRevealingLeakCount += r.temporalLeakage.outcomeRevealingIds.length
    unknownCitationLeakCount += r.temporalLeakage.unknownIds.length
    selfMatchLeakCount += r.retrieval.selfMatchCount
    if (r.entityNameLeak) entityNameLeakCount += 1
    brokenUrlCount += r.citationBreakdown.broken_url
    unmatchedSourceCount += r.citationBreakdown.unmatched_source
    temporalLeakFailCount += r.citationBreakdown.temporal_leak
    outcomeLeakFailCount += r.citationBreakdown.outcome_leak
    warningsCount += r.warnings.length
    if (r.abstained) abstainedCount += 1
    if (r.lootDropCalled) lootDropCallCount += 1
    if (r.lootDropExcludedReason !== null) lootDropExcludedCount += 1
  }

  return {
    k,
    caseCount: results.length,
    abstainedCount,
    lootDropCallCount,
    lootDropExcludedCount,
    scoredCaseCount: riskScores.count,
    meanRiskScore: riskScores.mean,
    retrieval: {
      evaluatedCount: precision.count,
      meanPrecisionAtK: precision.mean,
      meanRecallAtK: recall.mean,
      meanNdcgAtK: ndcg.mean,
      selfMatchLeakCount,
    },
    attribution: {
      macroF1: f1Result.macroF1 === null ? null : round4(f1Result.macroF1),
      activeLabels: f1Result.activeLabels,
      perLabel: f1Result.perLabel,
      meanUnsupportedAttributionRate: unsupported.mean,
      unsupportedEvaluatedCount: unsupported.count,
    },
    temporal: {
      citationValidityEvaluatedCount: citation.count,
      meanCitationValidity: citation.mean,
      citationFailures: {
        broken_url: brokenUrlCount,
        unmatched_source: unmatchedSourceCount,
        temporal_leak: temporalLeakFailCount,
        outcome_leak: outcomeLeakFailCount,
      },
      leakageCaseCount,
      postCutoffLeakCount,
      outcomeRevealingLeakCount,
      unknownCitationLeakCount,
      entityNameLeakCount,
    },
    operational: {
      totalLatencyMs: sumOrNull(results.map((r) => r.latencyMs)),
      meanLatencyMs: latency.mean,
      totalInputTokens: sumOrNull(results.map((r) => r.inputTokens)),
      totalOutputTokens: sumOrNull(results.map((r) => r.outputTokens)),
      totalCostUsd: sumOrNull(results.map((r) => r.costUsd)),
    },
    warningsCount,
  }
}

export async function runExperiment(options: ExperimentRunOptions): Promise<ExperimentRunReport> {
  if (!Object.hasOwn(EXPERIMENT_MATRIX, options.experiment)) {
    throw new Error(`Unsupported experiment '${String(options.experiment)}' (expected E0–E4)`)
  }
  if (options.split === 'held_out' && options.confirmHeldOutMilestone !== true) {
    throw new Error(
      "Refusing to execute against 'held_out' split without confirmHeldOutMilestone: true",
    )
  }
  const experimentConfig = EXPERIMENT_MATRIX[options.experiment]
  const k = options.k ?? 5
  if (!Number.isInteger(k) || k <= 0) {
    throw new RangeError(`k must be a positive integer, got ${String(k)}`)
  }
  const datasetDir = resolve(options.datasetDir)

  const lootDropSnapshotSha = options.lootDropSnapshotSha256 ?? null

  const metadata = buildRunMetadata({
    runId: options.runId,
    experiment: options.experiment,
    mode: options.mode,
    split: options.split,
    datasetDir,
    expectedCorpusSha256: options.expectedCorpusSha256,
    expectedEvidenceSnapshotSha256: options.expectedEvidenceSnapshotSha256,
    lootDropSnapshotSha256: lootDropSnapshotSha,
    verifyChangelogRefs: options.verifyChangelogRefs,
    model: options.model,
    promptPath: options.promptPath,
    promptCommit: options.promptCommit,
    promptChangelogRef: options.promptChangelogRef,
    scoringVersion: options.scoringVersion,
    scoringCommit: options.scoringCommit,
    scoringChangelogRef: options.scoringChangelogRef,
    repoRoot: options.repoRoot,
    ranAt: options.ranAt,
  })

  if (experimentConfig.useLootDrop && options.lootDropReader === undefined) {
    throw new Error(`Experiment '${options.experiment}' requires an injected lootDropReader`)
  }

  const splitPath = join(datasetDir, SPLIT_FILENAME[options.split])
  const evalCases = validateJsonlFile(splitPath)
  const evalCasesById = new Map<string, EvalCase>()
  const results: ExperimentCaseOutput[] = []

  for (let caseIndex = 0; caseIndex < evalCases.length; caseIndex += 1) {
    const evalCase = evalCases[caseIndex]
    const caseRef = formatOpaqueCaseRef(caseIndex)
    if (evalCase.split !== options.split) {
      throw new Error(
        `Case '${evalCase.id}' in ${splitPath} has split '${evalCase.split}', expected '${options.split}'`,
      )
    }
    if (evalCasesById.has(evalCase.id)) {
      throw new Error(`Duplicate case id '${evalCase.id}' in ${splitPath}`)
    }
    if (options.mode === 'backtest' && evalCase.assessment_cutoff === null) {
      throw new Error(
        `Case '${evalCase.id}' has assessment_cutoff: null and is ineligible for fail-closed 'backtest' mode`,
      )
    }
    evalCasesById.set(evalCase.id, evalCase)

    const warnings: string[] = []
    const allowedSources =
      options.mode === 'backtest'
        ? filterBacktestSources(evalCase.supporting_sources)
        : evalCase.supporting_sources.slice()

    const allowedSourceById = new Map(allowedSources.map((s) => [s.id, s]))
    // In live-search, never expose dataset supporting_sources (which may contain
    // outcome-revealing URLs/flags) to providers; keep allowedSources strictly internal.
    const providerAllowedSources = options.mode === 'backtest' ? allowedSources : []
    const providerCase = createBlindedCase(evalCase, caseRef, options.mode, providerAllowedSources)

    // E0 (native baseline) must remain independent of Falsify's plan().
    const derived =
      options.experiment === 'E0'
        ? { queries: [] as string[], warning: undefined }
        : deriveQueries(evalCase, options.termsByCaseId?.[evalCase.id])
    const queries = derived.queries
    if (derived.warning !== undefined) {
      warnings.push(derived.warning)
    }

    const rawSearchResults =
      experimentConfig.useWebSearch && options.searchProvider !== undefined
        ? await options.searchProvider({
            evalCase: structuredClone(providerCase),
            queries,
            allowedSources: providerAllowedSources.map((source) => ({ ...source })),
            mode: options.mode,
          })
        : []

    let searchResults = rawSearchResults
    if (options.mode === 'backtest' && rawSearchResults.length > 0) {
      // Fail-closed: require exact ID+URL match against the frozen pre-cutoff snapshot
      // AND reject any provider-supplied post-cutoff / outcome-revealing flag.
      searchResults = rawSearchResults.filter((result) => {
        if (result.available_at_cutoff === false || result.reveals_outcome === true) return false
        if (
          evalCase.assessment_cutoff !== null &&
          typeof result.published_at === 'string' &&
          result.published_at.trim().length > 0 &&
          result.published_at.trim() > evalCase.assessment_cutoff
        ) {
          return false
        }
        const approved = allowedSourceById.get(result.id)
        if (!approved) return false
        return normalizeSourceUrl(result.url) === normalizeSourceUrl(approved.url)
      })
      const droppedCount = rawSearchResults.length - searchResults.length
      if (droppedCount > 0) {
        warnings.push(
          `Dropped ${droppedCount} search result(s) in backtest mode not matching verified frozen pre-cutoff snapshot.`,
        )
      }
    }

    let lootDropCalled = false
    let lootDropExcludedReason: string | null = null
    let categoryData: CategoryBundle | CategoryStats | null = null
    let statsSource: string | null = null

    if (experimentConfig.useLootDrop && options.lootDropReader !== undefined) {
      lootDropCalled = true
      try {
        const rawCategoryData = await options.lootDropReader(evalCase.category)
        if (options.mode === 'backtest' && evalCase.assessment_cutoff !== null) {
          const check = sanitizeLootDropBundleForBacktest(
            rawCategoryData,
            evalCase.assessment_cutoff,
            options.lootDropSnapshotDate,
            options.lootDropSnapshotSha256,
          )
          categoryData = check.data
          lootDropExcludedReason = check.excludedReason
          if (check.excludedReason !== null) {
            warnings.push(`Loot Drop excluded in backtest mode: ${check.excludedReason}`)
          }
        } else {
          categoryData = rawCategoryData
        }
        if (categoryData !== null) {
          statsSource = isCategoryBundle(categoryData) ? categoryData.statsSource : 'direct'
          if (isCategoryBundle(categoryData)) {
            warnings.push(...categoryData.enrichmentWarnings)
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        lootDropExcludedReason = `Loot Drop lookup failed: ${msg}`
        warnings.push(`Loot Drop lookup failed for '${evalCase.category}': ${msg}`)
      }
    }

    const hostStart = performance.now()
    const hostResponse = await options.hostProvider({
      evalCase: structuredClone(providerCase),
      experiment: experimentConfig,
      mode: options.mode,
      queries,
      allowedSources: providerAllowedSources.map((source) => ({ ...source })),
      searchResults: structuredClone(searchResults),
      categoryData: categoryData === null ? null : structuredClone(categoryData),
    })
    const hostLatencyMs = hostResponse.latencyMs ?? Math.round(performance.now() - hostStart)

    const comparableCompanies = hostResponse.comparableCompanies ?? []
    const predictedCauses = hostResponse.predictedCauses ?? []
    const citedSourceIds = collectAllCitedSourceIds(
      hostResponse.citedSourceIds ?? [],
      predictedCauses,
    )
    const answers = hostResponse.answers ?? {}
    const abstained = hostResponse.abstained ?? false

    const retrievalScore = scoreRetrievalCase(
      comparableCompanies,
      evalCase.comparable_companies,
      undefined,
      k,
      evalCase.company,
    )
    const allowedIdSet = new Set(allowedSources.map((s) => s.id))
    const unsupportedRate = unsupportedAttributionRate(predictedCauses, allowedIdSet)
    // Pass full supporting_sources so post-cutoff/outcome sources classify as
    // temporal_leak/outcome_leak rather than generic unmatched_source.
    const citationBreakdown = citationValidityBreakdown(
      citedSourceIds,
      evalCase.supporting_sources,
      { enforceCutoff: options.mode === 'backtest' },
    )
    const temporalLeakage = checkTemporalLeakage(citedSourceIds, evalCase.supporting_sources)
    const answerEvidenceTexts = Object.values(answers)
      .map((entry) => entry?.evidence ?? '')
      .filter((text) => text.length > 0)
    const entityNameLeak =
      queries.some((q) => textMentionsTarget(q, evalCase)) ||
      comparableCompanies.some((c) => textMentionsTarget(c, evalCase)) ||
      (hostResponse.rationale ? textMentionsTarget(hostResponse.rationale, evalCase) : false) ||
      answerEvidenceTexts.some((ev) => textMentionsTarget(ev, evalCase))

    const score =
      experimentConfig.useLootDrop && options.mode === 'backtest' && lootDropExcludedReason !== null
        ? {
            scoringMode: experimentConfig.scoringMode,
            riskScore: null,
            coveragePercent: null,
            answeredDimensions: 0,
            unweightedScore: null,
            weightedScore: null,
            weightsUsed: null,
            reason: lootDropExcludedReason,
          }
        : computeCaseScore(experimentConfig.scoringMode, answers, extractStats(categoryData))

    results.push({
      caseId: evalCase.id,
      caseRef,
      legacyId: evalCase.legacy_id ?? null,
      category: evalCase.category,
      split: evalCase.split,
      promptMode: experimentConfig.promptMode,
      queries,
      allowedSourceIds: allowedSources.map((s) => s.id),
      lootDropCalled,
      lootDropExcludedReason,
      statsSource,
      searchResultCount: searchResults.length,
      comparableCompanies,
      predictedCauses,
      citedSourceIds,
      abstained,
      latencyMs: hostLatencyMs,
      inputTokens: hostResponse.inputTokens ?? null,
      outputTokens: hostResponse.outputTokens ?? null,
      costUsd: hostResponse.costUsd ?? null,
      retrieval: {
        precisionAtK: retrievalScore.precisionAtK,
        recallAtK: retrievalScore.recallAtK,
        ndcgAtK: retrievalScore.ndcgAtK,
        hits: retrievalScore.hits,
        relevantCount: retrievalScore.relevantCount,
        selfMatchCount: retrievalScore.selfMatchCount,
      },
      unsupportedAttributionRate: unsupportedRate,
      citationValidity: citationBreakdown.validity,
      citationBreakdown,
      entityNameLeak,
      temporalLeakage,
      score,
      warnings,
    })
  }

  const metrics = aggregateMetrics(results, evalCasesById, k)
  const finalMetadata =
    !experimentConfig.useLootDrop ||
    results.length === 0 ||
    (options.mode === 'backtest' && metrics.lootDropExcludedCount > 0)
      ? { ...metadata, lootdrop_snapshot_sha256: null }
      : metadata

  return {
    metadata: finalMetadata,
    experimentConfig,
    metrics,
    results,
  }
}

export function renderExperimentSummary(report: ExperimentRunReport): string {
  const { metadata, experimentConfig, metrics } = report
  const fmt = (value: number | null): string => (value === null ? 'n/a' : String(value))
  return [
    `# Run Summary: ${metadata.run_id}`,
    '',
    `- **Experiment:** \`${metadata.experiment}\` (prompt=\`${experimentConfig.promptMode}\`, webSearch=\`${experimentConfig.useWebSearch}\`, lootDrop=\`${experimentConfig.useLootDrop}\`, scoring=\`${experimentConfig.scoringMode}\`)`,
    `- **Mode:** \`${metadata.mode}\``,
    `- **Split:** \`${metadata.split}\` (${metrics.caseCount} case(s))`,
    `- **Model:** \`${metadata.model.provider}/${metadata.model.name}@${metadata.model.release}\``,
    `- **Corpus SHA-256:** \`${metadata.corpus_sha256}\``,
    `- **Ran at:** \`${metadata.ran_at}\``,
    '',
    '## Metrics',
    '',
    '| Metric | Value |',
    '| --- | ---: |',
    `| Cases | ${metrics.caseCount} |`,
    `| Abstained | ${metrics.abstainedCount} |`,
    `| Loot Drop calls | ${metrics.lootDropCallCount} |`,
    `| Loot Drop excluded (backtest) | ${metrics.lootDropExcludedCount} |`,
    `| Scored cases | ${metrics.scoredCaseCount} |`,
    `| Mean risk score | ${fmt(metrics.meanRiskScore)} |`,
    `| Mean Precision@${metrics.k} | ${fmt(metrics.retrieval.meanPrecisionAtK)} |`,
    `| Mean Recall@${metrics.k} | ${fmt(metrics.retrieval.meanRecallAtK)} |`,
    `| Mean nDCG@${metrics.k} | ${fmt(metrics.retrieval.meanNdcgAtK)} |`,
    `| Self-match leaks | ${metrics.retrieval.selfMatchLeakCount} |`,
    `| Attribution Macro F1 | ${fmt(metrics.attribution.macroF1)} |`,
    `| Mean unsupported attribution rate | ${fmt(metrics.attribution.meanUnsupportedAttributionRate)} |`,
    `| Mean citation validity | ${fmt(metrics.temporal.meanCitationValidity)} |`,
    `| Citation failures (broken/unmatched/temporal/outcome) | ${metrics.temporal.citationFailures.broken_url}/${metrics.temporal.citationFailures.unmatched_source}/${metrics.temporal.citationFailures.temporal_leak}/${metrics.temporal.citationFailures.outcome_leak} |`,
    `| Temporal leakage cases | ${metrics.temporal.leakageCaseCount} |`,
    `| Post-cutoff citation leaks | ${metrics.temporal.postCutoffLeakCount} |`,
    `| Outcome-revealing citation leaks | ${metrics.temporal.outcomeRevealingLeakCount} |`,
    `| Unknown citation leaks | ${metrics.temporal.unknownCitationLeakCount} |`,
    `| Entity-name / ID leaks | ${metrics.temporal.entityNameLeakCount} |`,
    `| Mean latency (ms) | ${fmt(metrics.operational.meanLatencyMs)} |`,
    `| Total cost (USD) | ${fmt(metrics.operational.totalCostUsd)} |`,
    `| Warnings | ${metrics.warningsCount} |`,
    '',
  ].join('\n')
}

export function writeRunDir(
  outputDir: string,
  report: ExperimentRunReport,
  options?: { baseDir?: string },
): string {
  assertValidRunId(report.metadata.run_id)
  const dir = resolve(outputDir)
  let realBase: string | null = null
  if (options?.baseDir !== undefined) {
    realBase = resolveRealPathWithFallback(options.baseDir)
    assertInsideBaseDir(resolveRealPathWithFallback(dir), realBase, dir)
  }
  mkdirSync(dir, { recursive: true })
  if (realBase !== null) {
    assertInsideBaseDir(realpathSync(dir), realpathSync(options!.baseDir!), dir)
  }
  writeFileSync(join(dir, 'metadata.json'), `${JSON.stringify(report.metadata, null, 2)}\n`)
  writeFileSync(join(dir, 'metrics.json'), `${JSON.stringify(report.metrics, null, 2)}\n`)
  writeFileSync(join(dir, 'results.json'), `${JSON.stringify(report.results, null, 2)}\n`)
  writeFileSync(join(dir, 'summary.md'), renderExperimentSummary(report))
  return dir
}
