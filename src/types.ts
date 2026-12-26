export const CAUSES = [
  'No Market Need', 'Ran Out of Cash', 'Team/Founder Conflict', 'Competition',
  'Product/Tech Failure', 'Legal/Regulatory', 'Unit Economics'
] as const
export type Cause = typeof CAUSES[number]
export type Market = 'low' | 'medium' | 'high'
export type Difficulty = 'easy' | 'medium' | 'hard'
export type Scalability = 1 | 2 | 3 | 4 | 5
export type RiskLevel = 0 | 1 | 2 | null
export interface ResearchInput { idea: string; proposalName?: string; terms?: string[]; category?: string }
export interface SearchSpec { name: string; queries: string[]; category: string | null }
export interface CategoryStats {
  url: string
  failures: number
  sharesPercent: Partial<Record<Cause, number>>
  capital: string | null
  averageYears: string | null
}
export interface Rebuild {
  url: string
  company: string
  rebuild: string
  cause: string | null
  market: Market | null
  scalability: Scalability | null
  difficulty: Difficulty | null
  concept: string | null
  terms: string[]
}
export interface SiteResult { comparisons: Rebuild[]; stats: CategoryStats | null; warnings: string[] }
export type HttpReader = (url: string) => Promise<string>
export type SiteReader = (spec: SearchSpec) => Promise<SiteResult>
export type CategoryReader = (category: string) => Promise<CategoryStats>
export interface RiskAnswer { level: RiskLevel; evidence: string }
export type RiskAnswers = Partial<Record<Cause, RiskAnswer>>
export interface InferredOpportunity {
  market: { value: Market | null; evidence: string }
  scalability: { value: Scalability | null; evidence: string }
  difficulty: { value: Difficulty | null; evidence: string }
}
