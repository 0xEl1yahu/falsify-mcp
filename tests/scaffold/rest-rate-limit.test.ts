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

// Write the remaining cases from the rate-limit lab, section 3.
test.todo('bad policy fails at startup')
test.todo('two callers at time zero')
test.todo('planning cannot consume the scoring budget')
