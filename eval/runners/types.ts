import type {
  CauseLabel,
  RunMetadata,
  RunMode,
  Split,
  SupportingSource,
} from '../schema/validate.ts'
import type {
  CitationValidityBreakdown,
  LabelMetrics,
  PredictedAttribution,
  TemporalLeakageResult,
} from '../scorers/index.ts'
import type {
  CategoryBundle,
  CategoryBundleReader,
  CategoryReader,
  CategoryStats,
  PrebuildAnswers,
  PrebuildDimension,
} from '../../src/domain/types.ts'

export type ExperimentId = 'E0' | 'E1' | 'E2' | 'E3' | 'E4'
export type PromptMode = 'baseline' | 'structured'
export type ScoringMode = 'none' | 'historical' | 'equal'

export interface ExperimentConfig {
  id: ExperimentId
  promptMode: PromptMode
  useWebSearch: boolean
  useLootDrop: boolean
  scoringMode: ScoringMode
}

export const EXPERIMENT_MATRIX: Readonly<Record<ExperimentId, ExperimentConfig>> = Object.freeze({
  E0: Object.freeze({
    id: 'E0',
    promptMode: 'baseline',
    useWebSearch: true,
    useLootDrop: false,
    scoringMode: 'none',
  }),
  E1: Object.freeze({
    id: 'E1',
    promptMode: 'structured',
    useWebSearch: true,
    useLootDrop: false,
    scoringMode: 'none',
  }),
  E2: Object.freeze({
    id: 'E2',
    promptMode: 'structured',
    useWebSearch: true,
    useLootDrop: true,
    scoringMode: 'none',
  }),
  E3: Object.freeze({
    id: 'E3',
    promptMode: 'structured',
    useWebSearch: true,
    useLootDrop: true,
    scoringMode: 'historical',
  }),
  E4: Object.freeze({
    id: 'E4',
    promptMode: 'structured',
    useWebSearch: true,
    useLootDrop: true,
    scoringMode: 'equal',
  }),
})

export interface ModelPin {
  provider: string
  name: string
  release: string
}

export interface GitProvenance {
  headCommit: string
  promptCommit: string
}

export interface SearchResult {
  id: string
  url: string
  title?: string
  snippet?: string
  published_at?: string | null
  available_at_cutoff?: boolean
  reveals_outcome?: boolean
}

export interface BlindedCase {
  case_ref: string
  category: string
  idea_blinded: string
  assessment_cutoff?: string | null
  supporting_sources?: SupportingSource[]
}

/** @deprecated Use BlindedCase with opaque case_ref and zero answer-key fields. */
export type BlindedEvalCase = BlindedCase

export interface HostInput {
  evalCase: BlindedCase
  experiment: ExperimentConfig
  mode: RunMode
  queries: string[]
  allowedSources: SupportingSource[]
  searchResults: SearchResult[]
  categoryData: CategoryBundle | CategoryStats | null
}

export interface HostResponse {
  comparableCompanies?: string[]
  predictedCauses?: PredictedAttribution[]
  citedSourceIds?: string[]
  answers?: PrebuildAnswers
  abstained?: boolean
  rationale?: string
  latencyMs?: number
  inputTokens?: number
  outputTokens?: number
  costUsd?: number
}

export type SearchProvider = (params: {
  evalCase: BlindedCase
  queries: string[]
  allowedSources: SupportingSource[]
  mode: RunMode
}) => Promise<SearchResult[]> | SearchResult[]

export type HostProvider = (input: HostInput) => Promise<HostResponse> | HostResponse

export interface ExperimentCaseScore {
  scoringMode: ScoringMode
  riskScore: number | null
  coveragePercent: number | null
  answeredDimensions: number
  unweightedScore: number | null
  weightedScore: number | null
  weightsUsed: Partial<Record<PrebuildDimension, number>> | null
  reason: string | null
}

export interface ExperimentCaseOutput {
  caseId: string
  caseRef: string
  legacyId: string | null
  category: string
  split: Split
  promptMode: PromptMode
  queries: string[]
  allowedSourceIds: string[]
  lootDropCalled: boolean
  lootDropExcludedReason: string | null
  statsSource: string | null
  searchResultCount: number
  comparableCompanies: string[]
  predictedCauses: PredictedAttribution[]
  citedSourceIds: string[]
  abstained: boolean
  latencyMs: number | null
  inputTokens: number | null
  outputTokens: number | null
  costUsd: number | null
  retrieval: {
    precisionAtK: number | null
    recallAtK: number | null
    ndcgAtK: number | null
    hits: number
    relevantCount: number
    selfMatchCount: number
  }
  unsupportedAttributionRate: number | null
  citationValidity: number | null
  citationBreakdown: CitationValidityBreakdown
  entityNameLeak: boolean
  temporalLeakage: TemporalLeakageResult
  score: ExperimentCaseScore
  warnings: string[]
}

export interface ExperimentRunMetrics {
  k: number
  caseCount: number
  abstainedCount: number
  lootDropCallCount: number
  lootDropExcludedCount: number
  scoredCaseCount: number
  meanRiskScore: number | null
  retrieval: {
    evaluatedCount: number
    meanPrecisionAtK: number | null
    meanRecallAtK: number | null
    meanNdcgAtK: number | null
    selfMatchLeakCount: number
  }
  attribution: {
    macroF1: number | null
    activeLabels: CauseLabel[]
    perLabel: Partial<Record<CauseLabel, LabelMetrics>>
    meanUnsupportedAttributionRate: number | null
    unsupportedEvaluatedCount: number
  }
  temporal: {
    citationValidityEvaluatedCount: number
    meanCitationValidity: number | null
    citationFailures: {
      broken_url: number
      unmatched_source: number
      temporal_leak: number
      outcome_leak: number
    }
    leakageCaseCount: number
    postCutoffLeakCount: number
    outcomeRevealingLeakCount: number
    unknownCitationLeakCount: number
    entityNameLeakCount: number
  }
  operational: {
    totalLatencyMs: number | null
    meanLatencyMs: number | null
    totalInputTokens: number | null
    totalOutputTokens: number | null
    totalCostUsd: number | null
  }
  warningsCount: number
}

export interface ExperimentRunOptions {
  runId: string
  experiment: ExperimentId
  mode: RunMode
  split: Split
  datasetDir: string
  expectedCorpusSha256?: string
  expectedEvidenceSnapshotSha256?: string
  lootDropSnapshotDate?: string
  lootDropSnapshotSha256?: string
  confirmHeldOutMilestone?: boolean
  verifyChangelogRefs?: boolean
  model: ModelPin
  promptPath?: string
  promptCommit?: string
  promptChangelogRef?: string
  scoringVersion?: string
  scoringCommit?: string
  scoringChangelogRef?: string
  repoRoot?: string
  ranAt?: string
  k?: number
  termsByCaseId?: Record<string, string[]>
  searchProvider?: SearchProvider
  hostProvider: HostProvider
  lootDropReader?: CategoryBundleReader | CategoryReader
}

export interface ExperimentRunReport {
  metadata: RunMetadata
  experimentConfig: ExperimentConfig
  metrics: ExperimentRunMetrics
  results: ExperimentCaseOutput[]
}
