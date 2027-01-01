export type Decision = { allowed: true } | { allowed: false; retryAfterSeconds: number }
export type Policy = { limit: number; windowMs: number }

export function createLimiter({ limit, windowMs }: Policy, now = () => performance.now()) {
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new RangeError('limit must be a positive safe integer')
  }
  if (!Number.isSafeInteger(windowMs) || windowMs <= 0) {
    throw new RangeError('windowMs must be a positive safe integer')
  }

  let used = 0
  let resetAt: number | undefined

  return function take(): Decision {
    const time = now()
    if (resetAt === undefined || time >= resetAt) {
      used = 0
      resetAt = time + windowMs
    }

    if (used >= limit) {
      const retryAfterSeconds = Math.ceil((resetAt - time) / 1000)
      return { allowed: false, retryAfterSeconds }
    }

    used += 1
    return { allowed: true }
  }
}
