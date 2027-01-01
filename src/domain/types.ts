export const CAUSES = [
  'No Market Need',
  'Ran Out of Cash',
  'Team/Founder Conflict',
  'Competition',
  'Product/Tech Failure',
  'Legal/Regulatory',
  'Unit Economics',
] as const

export type Cause = (typeof CAUSES)[number]
export type Market = 'low' | 'medium' | 'high'
export type Difficulty = 'easy' | 'medium' | 'hard'
export type Scalability = 1 | 2 | 3 | 4 | 5
export type RiskLevel = 0 | 1 | 2 | null

export interface CategoryEvidence {
  url: string
  excerpt: string
}

export interface CategoryInput {
  category?: string
  categoryEvidence?: CategoryEvidence
}

export interface ResearchInput extends CategoryInput {
  idea: string
  kind?: 'product' | 'feature'
  proposalName?: string
  terms?: string[]
}

export interface SearchSpec {
  name: string
  queries: string[]
  category: string | null
}

export interface CategoryStats {
  url: string
  failures: number
  sharesPercent: Partial<Record<Cause, number>>
  capital: string | null
  averageYears: string | null
}

export type HttpReader = (url: string) => Promise<string>
export type CategoryReader = (category: string) => Promise<CategoryStats>

export interface RiskAnswer {
  level: RiskLevel
  evidence: string
}

export type RiskAnswers = Partial<Record<Cause, RiskAnswer>>

export interface InferredOpportunity {
  market: { value: Market | null; evidence: string }
  scalability: { value: Scalability | null; evidence: string }
  difficulty: { value: Difficulty | null; evidence: string }
}

export interface Playbook {
  redFlags: string[]
  metricsToWatch: string[]
  keyTakeaways: string[]
}

export interface RelatedType {
  slug: string
  reason: string
}

export type GlobalBaseline = Partial<Record<Cause, { count: number; sharePercent: number }>>

export interface CategoryBundle {
  stats: CategoryStats
  statsSource: 'json' | 'html'
  staticSnapshotDate: string | null
  liveCount: number | null
  freshnessGap: number | null
  smallSampleWarning: boolean
  globalCanonicalTotal: number | null
  globalBaseline: GlobalBaseline | null
  playbook: Playbook | null
  relatedTypes: RelatedType[]
  enrichmentWarnings: string[]
}

export type CategoryBundleReader = (category: string) => Promise<CategoryBundle>

export const PREBUILD_DIMENSIONS = [
  'Market Crowding & Differentiation',
  'Buyer Pain & Switching Urgency',
  'Structural Unit Economics',
  'Technical & Distribution Feasibility',
  'Legal & Regulatory Exposure',
] as const

export type PrebuildDimension = (typeof PREBUILD_DIMENSIONS)[number]
export type PrebuildAnswers = Partial<Record<PrebuildDimension, RiskAnswer>>

export const PREBUILD_TO_CAUSE: Record<PrebuildDimension, Cause> = {
  'Market Crowding & Differentiation': 'Competition',
  'Buyer Pain & Switching Urgency': 'No Market Need',
  'Structural Unit Economics': 'Unit Economics',
  'Technical & Distribution Feasibility': 'Product/Tech Failure',
  'Legal & Regulatory Exposure': 'Legal/Regulatory',
}

export const INTERNAL_ONLY_CAUSES = ['Ran Out of Cash', 'Team/Founder Conflict'] as const
export type InternalOnlyCause = (typeof INTERNAL_ONLY_CAUSES)[number]
