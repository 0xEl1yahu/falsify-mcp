export { EXPERIMENT_MATRIX } from './types.ts'
export type {
  BlindedEvalCase,
  ExperimentCaseOutput,
  ExperimentCaseScore,
  ExperimentConfig,
  ExperimentId,
  ExperimentRunMetrics,
  ExperimentRunOptions,
  ExperimentRunReport,
  GitProvenance,
  HostInput,
  HostProvider,
  HostResponse,
  ModelPin,
  PromptMode,
  ScoringMode,
  SearchProvider,
  SearchResult,
} from './types.ts'

export {
  assertPinnedModel,
  assertValidRunId,
  buildRunMetadata,
  lookupGitProvenance,
  readPackageVersion,
  verifyCorpusIntegrity,
} from './provenance.ts'
export type { BuildRunMetadataInput } from './provenance.ts'

export { renderExperimentSummary, runExperiment, writeRunDir } from './run-experiment.ts'
export { compareBaseline } from './compare-baseline.ts'
export type { CompareBaselineOptions, CompareBaselineReport } from './compare-baseline.ts'
