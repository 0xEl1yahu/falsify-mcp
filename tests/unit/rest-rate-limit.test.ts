import test from 'node:test'
import assert from 'node:assert/strict'
import { createLimiter } from '../../src/rest/rate-limit.ts'

test('a rejected retry preserves the first deadline', () => {
  let ms = 100
  const take = createLimiter({ limit: 2, windowMs: 5000 }, () => ms)
  assert.deepEqual(take(), { allowed: true })
  ms = 200
  assert.deepEqual(take(), { allowed: true })
  ms = 3850
  assert.deepEqual(take(), { allowed: false, retryAfterSeconds: 2 })
  ms = 5099
  assert.deepEqual(take(), { allowed: false, retryAfterSeconds: 1 })
  ms = 5100
  assert.deepEqual(take(), { allowed: true })
})

test('bad policy fails at startup', () => {
  const invalidValues = [0, -1, 1.5, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]
  for (const bad of invalidValues) {
    assert.throws(() => createLimiter({ limit: bad, windowMs: 5000 }), RangeError)
    assert.throws(() => createLimiter({ limit: 2, windowMs: bad }), RangeError)
  }
})

test('two callers at time zero', () => {
  let ms = 0
  const take = createLimiter({ limit: 1, windowMs: 5000 }, () => ms)
  assert.deepEqual(take(), { allowed: true })
  assert.deepEqual(take(), { allowed: false, retryAfterSeconds: 5 })
  // Advance past several windows; no credit should accumulate.
  ms = 25_000
  assert.deepEqual(take(), { allowed: true })
  assert.deepEqual(take(), { allowed: false, retryAfterSeconds: 5 })
})

test('planning cannot consume the scoring budget', () => {
  const ms = 1000
  const planTake = createLimiter({ limit: 1, windowMs: 5000 }, () => ms)
  const scoreTake = createLimiter({ limit: 1, windowMs: 5000 }, () => ms)
  assert.deepEqual(planTake(), { allowed: true })
  assert.deepEqual(planTake(), { allowed: false, retryAfterSeconds: 5 })
  assert.deepEqual(scoreTake(), { allowed: true })
  assert.deepEqual(scoreTake(), { allowed: false, retryAfterSeconds: 5 })
})
