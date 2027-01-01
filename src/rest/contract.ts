import { z } from 'zod'
import { prebuildFramework } from '../domain/prebuild-scoring.ts'
import type { PrebuildDimensionSpec } from '../domain/prebuild-scoring.ts'
import { assess, plan, research } from '../domain/research.ts'
import { answerSchema, assessmentFields, researchSchema } from '../domain/schemas.ts'
import { PREBUILD_DIMENSIONS } from '../domain/types.ts'
import type {
  CategoryBundleReader,
  CategoryInput,
  CategoryReader,
  PrebuildAnswers,
  PrebuildDimension,
  RiskAnswer,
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

export function sanitizeWarnings(warnings: string[]): string[] {
  return warnings.map((warning) => {
    const lower = warning.toLowerCase()
    if (lower.includes('429') || lower.includes('rate')) {
      return 'Category lookup was rate limited upstream; continuing with partial guidance.'
    }
    if (lower.includes('duplicate')) return 'Category excerpt contains a duplicate failure cause.'
    if (lower.includes('missing category'))
      return 'Category data did not contain usable failure counts.'
    if (lower.includes('exceed') || lower.includes('percent') || lower.includes('negative')) {
      return 'Category failure distribution could not be used.'
    }
    if (lower.includes('timeout')) return 'Category lookup timed out.'
    return 'Category data unavailable; continuing with partial guidance.'
  })
}

export function checkCategory(input: CategoryInput): void {
  if (!input.category) {
    if (input.categoryEvidence) {
      throw new InputError([
        { path: 'category', message: 'Supply the matching category for the excerpt.' },
      ])
    }
    return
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
  try {
    plan(input)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid proposal input.'
    const path = message.toLowerCase().includes('category') ? 'category' : 'idea'
    throw new InputError([{ path, message }])
  }
  const output = await research(input, read)
  return {
    ...output,
    prebuildFramework: restFramework,
    priorities: output.priorities.map((entry) => ({
      ...entry,
      dimension: dimensionIds[entry.dimension],
    })),
    warnings: sanitizeWarnings(output.warnings),
    enrichmentWarnings: sanitizeWarnings(output.enrichmentWarnings),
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
  const output = await assess({ ...input, answers: toPrebuildAnswers(input.answers) }, read)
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
    status: output.warnings.length ? 'partial' : 'ok',
    warnings: sanitizeWarnings(output.warnings),
    enrichmentWarnings: sanitizeWarnings(output.enrichmentWarnings),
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
