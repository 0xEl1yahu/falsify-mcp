import { prebuildFramework } from '../domain/prebuild-scoring.ts'
import type { PrebuildDimensionSpec } from '../domain/prebuild-scoring.ts'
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
