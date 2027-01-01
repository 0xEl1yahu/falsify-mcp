import { z } from 'zod'
import { PREBUILD_DIMENSIONS } from './types.ts'
import type { PrebuildDimension } from './types.ts'

export const ideaText = z.string().trim().min(1).max(6000)
const reason = z.string().trim().min(1).max(2000)
const category = z.string().trim().min(1).max(80)

export const guidanceFields = {
  category: category
    .optional()
    .describe(
      'Generic Loot Drop product category, e.g. Developer Tools. Omit if there is no good fit.',
    ),
  categoryEvidence: z
    .object({
      url: z.string().max(256),
      excerpt: z.string().trim().min(1).max(4000),
    })
    .strict()
    .optional()
    .describe(
      'Optional host fallback. Copy the exact categoryUrl and the published failure count and percentage rows as plain text.',
    ),
}

export const answerSchema = z
  .object({
    level: z.union([z.literal(0), z.literal(1), z.literal(2), z.null()]),
    evidence: reason,
  })
  .strict()

const responses = z
  .object(
    Object.fromEntries(PREBUILD_DIMENSIONS.map((d) => [d, answerSchema.optional()])) as Record<
      PrebuildDimension,
      ReturnType<typeof answerSchema.optional>
    >,
  )
  .strict()

export const inferredOpportunitySchema = z
  .object({
    market: z
      .object({ value: z.enum(['low', 'medium', 'high']).nullable(), evidence: reason })
      .strict(),
    scalability: z
      .object({
        value: z.union([
          z.literal(1),
          z.literal(2),
          z.literal(3),
          z.literal(4),
          z.literal(5),
          z.null(),
        ]),
        evidence: reason,
      })
      .strict(),
    difficulty: z
      .object({ value: z.enum(['easy', 'medium', 'hard']).nullable(), evidence: reason })
      .strict(),
  })
  .strict()

export const assessmentFields = {
  proposalName: ideaText.optional(),
  ...guidanceFields,
  opportunity: inferredOpportunitySchema.optional(),
  unitCost: z
    .number()
    .finite()
    .nonnegative()
    .transform((v) => (Object.is(v, -0) ? 0 : v))
    .optional(),
}

export const researchSchema = z
  .object({
    idea: ideaText,
    kind: z.enum(['product', 'feature']).optional(),
    proposalName: ideaText.optional(),
    ...guidanceFields,
    terms: z.array(z.string().trim().min(1).max(60)).max(4).optional(),
  })
  .strict()

export const assessmentSchema = z
  .object({
    ...assessmentFields,
    answers: responses,
  })
  .strict()
