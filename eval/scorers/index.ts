export { ndcgAtK, precisionAtK, recallAtK, scoreRetrievalCase } from './retrieval.ts'
export type { RetrievalCaseScore } from './retrieval.ts'

export { macroF1, unsupportedAttributionRate } from './attribution.ts'
export type {
  AttributionCase,
  LabelMetrics,
  MacroF1Options,
  MacroF1Result,
  PredictedAttribution,
} from './attribution.ts'

export {
  checkTemporalLeakage,
  citationValidity,
  citationValidityBreakdown,
  filterBacktestSources,
  isValidHttpUrl,
} from './temporal.ts'
export type {
  CitationValidityBreakdown,
  CitationValidityOptions,
  TemporalLeakageResult,
} from './temporal.ts'

export {
  buildManifest,
  computeCorpusSha256,
  computeEvidenceSnapshotSha256,
  countJsonlRecords,
  sha256Hex,
  verifyManifest,
} from './manifest.ts'
export type {
  BuildManifestOptions,
  BuiltManifest,
  ManifestVerificationResult,
  VerifyManifestOptions,
} from './manifest.ts'
