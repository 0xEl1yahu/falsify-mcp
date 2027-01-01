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
import { validateJsonlFile } from '../schema/validate.ts'
import type { EvalCase, Split, SupportingSource } from '../schema/validate.ts'
import {
  checkTemporalLeakage,
  citationValidity,
  filterBacktestSources,
  macroF1,
  scoreRetrievalCase,
  unsupportedAttributionRate,
} from '../scorers/index.ts'
import { assertValidRunId, buildRunMetadata } from './provenance.ts'
import { EXPERIMENT_MATRIX } from './types.ts'
import type {
  BlindedEvalCase,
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

function createBlindedBacktestCase(
  evalCase: EvalCase,
  allowedSources: SupportingSource[],
): BlindedEvalCase {
  return {
    id: evalCase.id,
    category: evalCase.category,
    idea_blinded: evalCase.idea_blinded,
    assessment_cutoff: evalCase.assessment_cutoff,
    externally_observable_signals: evalCase.externally_observable_signals.slice(),
    supporting_sources: allowedSources.map((source) => ({ ...source })),
    split: evalCase.split,
  }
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

  const attributionCases = results.map((r) => {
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
  let warningsCount = 0
  let abstainedCount = 0
  let lootDropCallCount = 0

  for (const r of results) {
    if (r.temporalLeakage.leaked) leakageCaseCount += 1
    postCutoffLeakCount += r.temporalLeakage.postCutoffIds.length
    outcomeRevealingLeakCount += r.temporalLeakage.outcomeRevealingIds.length
    unknownCitationLeakCount += r.temporalLeakage.unknownIds.length
    warningsCount += r.warnings.length
    if (r.abstained) abstainedCount += 1
    if (r.lootDropCalled) lootDropCallCount += 1
  }

  return {
    k,
    caseCount: results.length,
    abstainedCount,
    lootDropCallCount,
    scoredCaseCount: riskScores.count,
    meanRiskScore: riskScores.mean,
    retrieval: {
      evaluatedCount: precision.count,
      meanPrecisionAtK: precision.mean,
      meanRecallAtK: recall.mean,
      meanNdcgAtK: ndcg.mean,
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
      leakageCaseCount,
      postCutoffLeakCount,
      outcomeRevealingLeakCount,
      unknownCitationLeakCount,
    },
    warningsCount,
  }
}

export async function runExperiment(options: ExperimentRunOptions): Promise<ExperimentRunReport> {
  if (!Object.hasOwn(EXPERIMENT_MATRIX, options.experiment)) {
    throw new Error(`Unsupported experiment '${String(options.experiment)}' (expected E0–E4)`)
  }
  const experimentConfig = EXPERIMENT_MATRIX[options.experiment]
  const k = options.k ?? 5
  if (!Number.isInteger(k) || k <= 0) {
    throw new RangeError(`k must be a positive integer, got ${String(k)}`)
  }
  const datasetDir = resolve(options.datasetDir)

  const metadata = buildRunMetadata({
    runId: options.runId,
    experiment: options.experiment,
    mode: options.mode,
    split: options.split,
    datasetDir,
    expectedCorpusSha256: options.expectedCorpusSha256,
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

  for (const evalCase of evalCases) {
    if (evalCase.split !== options.split) {
      throw new Error(
        `Case '${evalCase.id}' in ${splitPath} has split '${evalCase.split}', expected '${options.split}'`,
      )
    }
    if (evalCasesById.has(evalCase.id)) {
      throw new Error(`Duplicate case id '${evalCase.id}' in ${splitPath}`)
    }
    evalCasesById.set(evalCase.id, evalCase)

    const warnings: string[] = []
    const allowedSources =
      options.mode === 'backtest'
        ? filterBacktestSources(evalCase.supporting_sources)
        : evalCase.supporting_sources.slice()

    const providerCase =
      options.mode === 'backtest' ? createBlindedBacktestCase(evalCase, allowedSources) : evalCase

    const disallowedSources = evalCase.supporting_sources.filter(
      (s) => s.available_at_cutoff === false || s.reveals_outcome === true,
    )
    const disallowedSourceIds = new Set(disallowedSources.map((s) => s.id))
    const disallowedSourceUrls = new Set(disallowedSources.map((s) => normalizeSourceUrl(s.url)))

    const derived = deriveQueries(evalCase, options.termsByCaseId?.[evalCase.id])
    const queries = derived.queries
    if (derived.warning !== undefined) {
      warnings.push(derived.warning)
    }

    const rawSearchResults =
      experimentConfig.useWebSearch && options.searchProvider !== undefined
        ? await options.searchProvider({
            evalCase: structuredClone(providerCase),
            queries,
            allowedSources: allowedSources.map((source) => ({ ...source })),
            mode: options.mode,
          })
        : []

    let searchResults = rawSearchResults
    if (options.mode === 'backtest' && rawSearchResults.length > 0) {
      searchResults = rawSearchResults.filter((result) => {
        if (result.available_at_cutoff === false || result.reveals_outcome === true) return false
        if (disallowedSourceIds.has(result.id)) return false
        if (disallowedSourceUrls.has(normalizeSourceUrl(result.url))) return false
        if (
          evalCase.assessment_cutoff !== null &&
          typeof result.published_at === 'string' &&
          result.published_at.trim().length > 0 &&
          result.published_at.trim() > evalCase.assessment_cutoff
        ) {
          return false
        }
        return true
      })
      const droppedCount = rawSearchResults.length - searchResults.length
      if (droppedCount > 0) {
        warnings.push(
          `Dropped ${droppedCount} search result(s) in backtest mode due to cutoff or outcome leakage.`,
        )
      }
    }

    let lootDropCalled = false
    let categoryData: CategoryBundle | CategoryStats | null = null
    let statsSource: string | null = null

    if (experimentConfig.useLootDrop && options.lootDropReader !== undefined) {
      lootDropCalled = true
      try {
        categoryData = await options.lootDropReader(evalCase.category)
        statsSource = isCategoryBundle(categoryData) ? categoryData.statsSource : 'direct'
        if (isCategoryBundle(categoryData)) {
          warnings.push(...categoryData.enrichmentWarnings)
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        warnings.push(`Loot Drop lookup failed for '${evalCase.category}': ${msg}`)
      }
    }

    const hostResponse = await options.hostProvider({
      evalCase: structuredClone(providerCase),
      experiment: experimentConfig,
      mode: options.mode,
      queries,
      allowedSources: allowedSources.map((source) => ({ ...source })),
      searchResults,
      categoryData,
    })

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
    )
    const allowedIdSet = new Set(allowedSources.map((s) => s.id))
    const unsupportedRate = unsupportedAttributionRate(predictedCauses, allowedIdSet)
    const validity = citationValidity(citedSourceIds, evalCase.supporting_sources)
    const temporalLeakage = checkTemporalLeakage(citedSourceIds, evalCase.supporting_sources)

    const score = computeCaseScore(
      experimentConfig.scoringMode,
      answers,
      extractStats(categoryData),
    )

    results.push({
      caseId: evalCase.id,
      legacyId: evalCase.legacy_id ?? null,
      category: evalCase.category,
      split: evalCase.split,
      promptMode: experimentConfig.promptMode,
      queries,
      allowedSourceIds: allowedSources.map((s) => s.id),
      lootDropCalled,
      statsSource,
      searchResultCount: searchResults.length,
      comparableCompanies,
      predictedCauses,
      citedSourceIds,
      abstained,
      retrieval: {
        precisionAtK: retrievalScore.precisionAtK,
        recallAtK: retrievalScore.recallAtK,
        ndcgAtK: retrievalScore.ndcgAtK,
        hits: retrievalScore.hits,
        relevantCount: retrievalScore.relevantCount,
      },
      unsupportedAttributionRate: unsupportedRate,
      citationValidity: validity,
      temporalLeakage,
      score,
      warnings,
    })
  }

  return {
    metadata,
    experimentConfig,
    metrics: aggregateMetrics(results, evalCasesById, k),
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
    `| Scored cases | ${metrics.scoredCaseCount} |`,
    `| Mean risk score | ${fmt(metrics.meanRiskScore)} |`,
    `| Mean Precision@${metrics.k} | ${fmt(metrics.retrieval.meanPrecisionAtK)} |`,
    `| Mean Recall@${metrics.k} | ${fmt(metrics.retrieval.meanRecallAtK)} |`,
    `| Mean nDCG@${metrics.k} | ${fmt(metrics.retrieval.meanNdcgAtK)} |`,
    `| Attribution Macro F1 | ${fmt(metrics.attribution.macroF1)} |`,
    `| Mean unsupported attribution rate | ${fmt(metrics.attribution.meanUnsupportedAttributionRate)} |`,
    `| Mean citation validity | ${fmt(metrics.temporal.meanCitationValidity)} |`,
    `| Temporal leakage cases | ${metrics.temporal.leakageCaseCount} |`,
    `| Post-cutoff citation leaks | ${metrics.temporal.postCutoffLeakCount} |`,
    `| Outcome-revealing citation leaks | ${metrics.temporal.outcomeRevealingLeakCount} |`,
    `| Unknown citation leaks | ${metrics.temporal.unknownCitationLeakCount} |`,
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
