import { z } from 'zod'
import { prebuildFramework } from '../domain/prebuild-scoring.ts'
import type { PrebuildDimensionSpec } from '../domain/prebuild-scoring.ts'
import { assess, containsProposalName, plan, research } from '../domain/research.ts'
import { answerSchema, assessmentFields, researchSchema } from '../domain/schemas.ts'
import { PREBUILD_DIMENSIONS } from '../domain/types.ts'
import type {
  CategoryBundleReader,
  CategoryInput,
  CategoryReader,
  PrebuildAnswers,
  PrebuildDimension,
  RiskAnswer,
  SearchSpec,
} from '../domain/types.ts'
import { categoryUrl } from '../loot-drop/site.ts'

export type Reader = CategoryBundleReader | CategoryReader

export const dimensionIds = {
  'Market Crowding & Differentiation': 'market_crowding',
  'Buyer Pain & Switching Urgency': 'buyer_pain',
  'Structural Unit Economics': 'unit_economics',
  'Technical & Distribution Feasibility': 'feasibility',
  'Legal & Regulatory Exposure': 'regulatory',
} as const satisfies Record<PrebuildDimension, string>

export type DimensionId = (typeof dimensionIds)[PrebuildDimension]

export const restFramework = Object.fromEntries(
  PREBUILD_DIMENSIONS.map((label) => [dimensionIds[label], { label, ...prebuildFramework[label] }]),
) as Record<DimensionId, PrebuildDimensionSpec & { label: PrebuildDimension }>

export interface InputIssue {
  path: string
  message: string
}

export class InputError extends Error {
  readonly issues: InputIssue[]

  constructor(issues: InputIssue[], message = 'Check the request fields.') {
    super(message)
    this.name = 'InputError'
    this.issues = issues
  }
}

export const REST_NEXT_STEP =
  'Gather current evidence, check incumbent shutdowns, then POST /v1/assessments.'

function toInputIssues(error: z.ZodError): InputIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message:
      issue.code === 'unrecognized_keys' ? 'Unexpected field.' : issue.message || 'Invalid value.',
  }))
}

const RATE_LIMIT_RE = /(?:^|[\W_])429(?:$|[\W_])|rate[\s_-]*limit/i

export function sanitizeWarnings(warnings: string[]): string[] {
  return warnings.map((warning) => {
    const lower = warning.toLowerCase()
    if (RATE_LIMIT_RE.test(warning)) {
      return 'Category lookup was rate limited upstream; continuing with partial guidance.'
    }
    if (lower.includes('exceeded size limit') || lower.includes('size limit')) {
      return 'Category response exceeded size limit; continuing with partial guidance.'
    }
    if (lower.includes('duplicate')) return 'Category excerpt contains a duplicate failure cause.'
    if (lower.includes('missing category'))
      return 'Category data did not contain usable failure counts.'
    if (
      lower.includes('%') ||
      lower.includes('percent') ||
      lower.includes('negative') ||
      lower.includes('failure shares') ||
      lower.includes('sum to 100')
    ) {
      return 'Category failure distribution could not be used.'
    }
    if (lower.includes('timeout')) return 'Category lookup timed out.'
    return 'Category data unavailable; continuing with partial guidance.'
  })
}

export function sanitizeEnrichmentWarnings(warnings: string[]): string[] {
  return warnings.map((warning) => {
    const lower = warning.toLowerCase()
    const isRateLimited = RATE_LIMIT_RE.test(warning)
    if (lower.includes('json primary fetch failed')) {
      return isRateLimited
        ? 'Primary JSON category lookup was rate limited upstream; fell back to HTML data.'
        : 'Primary JSON category data unavailable; fell back to HTML data.'
    }
    if (lower.includes('dropped') && lower.includes('non-canonical')) {
      return 'Non-canonical rows were excluded from global baseline statistics.'
    }
    if (lower.includes('lower than snapshot count')) {
      return 'Live category count is lower than the static snapshot count.'
    }
    if (lower.includes('freshness')) {
      return 'Live category freshness metadata was unavailable or inconsistent.'
    }
    if (isRateLimited) {
      return 'Optional category enrichment was rate limited upstream; continuing with available guidance.'
    }
    if (lower.includes('exceeded size limit') || lower.includes('size limit')) {
      return 'Optional category enrichment response exceeded size limit.'
    }
    if (lower.includes('timeout')) {
      return 'Optional category enrichment timed out.'
    }
    if (lower.includes('topcauses')) {
      return 'Global baseline failure-cause statistics were unavailable.'
    }
    if (lower.includes('database-stats')) {
      return 'Global baseline statistics were unavailable; continuing with available guidance.'
    }
    if (lower.includes('database-explore')) {
      return 'Live category count was unavailable; continuing with available guidance.'
    }
    return 'Optional category enrichment unavailable; continuing with available guidance.'
  })
}

export function checkCategory(input: CategoryInput & { proposalName?: string }): void {
  if (!input.category) {
    if (input.categoryEvidence) {
      throw new InputError([
        { path: 'category', message: 'Supply the matching category for the excerpt.' },
      ])
    }
    return
  }
  if (input.proposalName && containsProposalName(input.category, input.proposalName)) {
    throw new InputError([
      { path: 'category', message: 'Supply a generic Loot Drop product category.' },
    ])
  }
  let url: string
  try {
    url = categoryUrl(input.category)
  } catch {
    throw new InputError([{ path: 'category', message: 'Supply a valid generic category slug.' }])
  }
  if (input.categoryEvidence && input.categoryEvidence.url !== url) {
    throw new InputError([
      { path: 'categoryEvidence.url', message: `Expected excerpt URL ${url}.` },
    ])
  }
}

const restAnswerMap = z
  .object(
    Object.fromEntries(
      PREBUILD_DIMENSIONS.map((label) => [dimensionIds[label], answerSchema.optional()]),
    ) as Record<DimensionId, ReturnType<typeof answerSchema.optional>>,
  )
  .strict()

export const restAssessmentSchema = z
  .object({
    ...assessmentFields,
    answers: restAnswerMap,
  })
  .strict()

export async function researchPlan(body: unknown, read?: Reader) {
  const parsed = researchSchema.safeParse(body)
  if (!parsed.success) throw new InputError(toInputIssues(parsed.error))
  const input = parsed.data
  checkCategory(input)
  let spec: SearchSpec
  try {
    spec = plan(input)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid proposal input.'
    const path = message.toLowerCase().includes('category') ? 'category' : 'idea'
    throw new InputError([{ path, message }])
  }
  const output = await research(input, read, spec)
  return {
    ...output,
    prebuildFramework: restFramework,
    priorities: output.priorities.map((entry) => ({
      ...entry,
      dimension: dimensionIds[entry.dimension],
    })),
    warnings: sanitizeWarnings(output.warnings),
    enrichmentWarnings: sanitizeEnrichmentWarnings(output.enrichmentWarnings),
    nextStep: REST_NEXT_STEP,
  }
}

export function toPrebuildAnswers(
  answers: Partial<Record<DimensionId, RiskAnswer | undefined>>,
): PrebuildAnswers {
  const mapped: PrebuildAnswers = {}
  for (const label of PREBUILD_DIMENSIONS) {
    const id = dimensionIds[label]
    if (answers[id] !== undefined) {
      mapped[label] = answers[id]
    }
  }
  return mapped
}

export async function assessment(body: unknown, read?: Reader) {
  const parsed = restAssessmentSchema.safeParse(body)
  if (!parsed.success) throw new InputError(toInputIssues(parsed.error))
  const input = parsed.data
  checkCategory(input)
  let output: Awaited<ReturnType<typeof assess>>
  try {
    output = await assess({ ...input, answers: toPrebuildAnswers(input.answers) }, read)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid assessment input.'
    if (message.toLowerCase().includes('category')) {
      throw new InputError([{ path: 'category', message }])
    }
    throw err
  }
  const weighted = output.risk.weighted
    ? {
        ...output.risk.weighted,
        weights: Object.fromEntries(
          PREBUILD_DIMENSIONS.map((label) => [
            dimensionIds[label],
            output.risk.weighted!.weights[label],
          ]),
        ) as Record<DimensionId, number>,
        omittedDimensions: output.risk.weighted.omittedDimensions.map(
          (label) => dimensionIds[label],
        ),
      }
    : null

  return {
    ...output,
    warnings: sanitizeWarnings(output.warnings),
    enrichmentWarnings: sanitizeEnrichmentWarnings(output.enrichmentWarnings),
    risk: {
      ...output.risk,
      vector: output.risk.vector.map((entry) => ({
        ...entry,
        dimension: dimensionIds[entry.dimension],
      })),
      weighted,
    },
  }
}
