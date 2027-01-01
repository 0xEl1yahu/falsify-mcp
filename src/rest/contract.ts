import { z } from 'zod'
import { prebuildFramework } from '../domain/prebuild-scoring.ts'
import type { PrebuildDimensionSpec } from '../domain/prebuild-scoring.ts'
import { answerSchema, assessmentFields } from '../domain/schemas.ts'
import { PREBUILD_DIMENSIONS } from '../domain/types.ts'
import type { PrebuildDimension } from '../domain/types.ts'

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
