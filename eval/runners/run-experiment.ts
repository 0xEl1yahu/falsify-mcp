import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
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
import type { EvalCase, Split } from '../schema/validate.ts'
import {
  checkTemporalLeakage,
  citationValidity,
  filterBacktestSources,
  macroF1,
  scoreRetrievalCase,
  unsupportedAttributionRate,
} from '../scorers/index.ts'
import { buildRunMetadata } from './provenance.ts'
import { EXPERIMENT_MATRIX } from './types.ts'
import type {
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

const EQUAL_WEIGHTS: Record<PrebuildDimension, number> = {
  'Market Crowding & Differentiation': 0.2,
  'Buyer Pain & Switching Urgency': 0.2,
  'Structural Unit Economics': 0.2,
  'Technical & Distribution Feasibility': 0.2,
  'Legal & Regulatory Exposure': 0.2,
}

const round2 = (value: number): number => Math.round(value * 100) / 100
const round4 = (value: number): number => Math.round(value * 10000) / 10000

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
      weightsUsed: { ...EQUAL_WEIGHTS },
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

function deriveQueries(evalCase: EvalCase, termsOverride?: string[]): string[] {
  try {
    return plan({
      idea: evalCase.idea_blinded,
      category: evalCase.category,
      terms: termsOverride,
    }).queries
  } catch {
    return []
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
  const experimentConfig = EXPERIMENT_MATRIX[options.experiment]
  if (!experimentConfig) {
    throw new Error(`Unsupported experiment '${String(options.experiment)}' (expected E0–E4)`)
  }
  const k = options.k ?? 5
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
    evalCasesById.set(evalCase.id, evalCase)

    const warnings: string[] = []
    const allowedSources =
      options.mode === 'backtest'
        ? filterBacktestSources(evalCase.supporting_sources)
        : evalCase.supporting_sources.slice()

    const queries = deriveQueries(evalCase, options.termsByCaseId?.[evalCase.id])
    const searchResults =
      experimentConfig.useWebSearch && options.searchProvider !== undefined
        ? await options.searchProvider({
            evalCase,
            queries,
            allowedSources,
            mode: options.mode,
          })
        : []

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
      evalCase,
      experiment: experimentConfig,
      mode: options.mode,
      queries,
      allowedSources,
      searchResults,
      categoryData,
    })

    const comparableCompanies = hostResponse.comparableCompanies ?? []
    const predictedCauses = hostResponse.predictedCauses ?? []
    const citedSourceIds = hostResponse.citedSourceIds ?? []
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

export function writeRunDir(outputDir: string, report: ExperimentRunReport): string {
  const dir = resolve(outputDir)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'metadata.json'), `${JSON.stringify(report.metadata, null, 2)}\n`)
  writeFileSync(join(dir, 'metrics.json'), `${JSON.stringify(report.metrics, null, 2)}\n`)
  writeFileSync(join(dir, 'results.json'), `${JSON.stringify(report.results, null, 2)}\n`)
  writeFileSync(join(dir, 'summary.md'), renderExperimentSummary(report))
  return dir
}
