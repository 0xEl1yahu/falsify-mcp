import assert from 'node:assert/strict'
import test from 'node:test'
import { prebuildFramework } from '../../src/domain/prebuild-scoring.ts'
import { PREBUILD_DIMENSIONS } from '../../src/domain/types.ts'
import { dimensionIds, restFramework } from '../../src/rest/contract.ts'

test('framework maps each ID to one rubric', () => {
  assert.deepEqual(Object.keys(restFramework), [
    'market_crowding',
    'buyer_pain',
    'unit_economics',
    'feasibility',
    'regulatory',
  ])
  const labels = Object.values(restFramework).map((entry) => entry.label)
  assert.deepEqual(labels, PREBUILD_DIMENSIONS)
  for (const label of PREBUILD_DIMENSIONS) {
    const id = dimensionIds[label]
    assert.deepEqual(restFramework[id], { label, ...prebuildFramework[label] })
  }
})
