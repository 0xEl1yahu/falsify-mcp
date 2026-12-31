export type Decision = { allowed: true } | { allowed: false; retryAfterSeconds: number }
export type Policy = { limit: number; windowMs: number }

// Replace each blank with your own code. Remove this helper after G.
function blank<T>(step: string, inputs: Record<string, unknown>): T {
  throw new Error(`Fill in ${step} using ${Object.keys(inputs).join(', ')}`)
}

export function createLimiter({ limit, windowMs }: Policy, now = () => performance.now()) {
  blank('A: validate the policy', { limit, windowMs })
  let used = 0
  let resetAt: number | undefined

  return function take(): Decision {
    const time = now()
    if (
      blank<boolean>('B: is this the first attempt or has the window expired?', { time, resetAt })
    ) {
      used = blank('C: how many slots were used in this new window?', {})
      resetAt = blank('D: when does this window end?', { time, windowMs })
    }

    if (blank<boolean>('E: would admitting one more exceed the budget?', { used, limit })) {
      const retryAfterSeconds = blank<number>('F: convert the remaining time to seconds', {
        resetAt,
        time,
      })
      return { allowed: false, retryAfterSeconds }
    }

    blank('G: record exactly one admitted attempt', { used })
    return { allowed: true }
  }
}
