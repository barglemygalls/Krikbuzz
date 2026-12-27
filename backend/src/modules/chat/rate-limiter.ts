export interface RateLimitResult {
  allowed: boolean
  retryAfterMs: number
  remaining: number
}

export interface ChatRateLimiter {
  consume(userId: string): RateLimitResult
}

export function createSlidingWindowRateLimiter(options: {
  maxRequests?: number
  windowMs?: number
  now?: () => number
  maxTrackedUsers?: number
} = {}): ChatRateLimiter {
  const maxRequests = options.maxRequests ?? 5
  const windowMs = options.windowMs ?? 10_000
  const now = options.now ?? (() => Date.now())
  const maxTrackedUsers = options.maxTrackedUsers ?? 50_000
  const buckets = new Map<string, number[]>()
  let operations = 0

  function prune(currentTime: number) {
    const cutoff = currentTime - windowMs
    for (const [key, timestamps] of buckets) {
      const active = timestamps.filter((timestamp) => timestamp > cutoff)
      if (active.length === 0) buckets.delete(key)
      else if (active.length !== timestamps.length) buckets.set(key, active)
    }
  }

  return {
    consume(userId: string): RateLimitResult {
      const currentTime = now()
      const cutoff = currentTime - windowMs
      operations += 1
      if (operations % 256 === 0 || buckets.size > maxTrackedUsers) prune(currentTime)

      const existing = buckets.get(userId) ?? []
      const active = existing.filter((timestamp) => timestamp > cutoff)
      if (active.length >= maxRequests) {
        buckets.set(userId, active)
        const retryAfterMs = Math.max(1, active[0] + windowMs - currentTime)
        return { allowed: false, retryAfterMs, remaining: 0 }
      }
      active.push(currentTime)
      buckets.set(userId, active)
      return { allowed: true, retryAfterMs: 0, remaining: Math.max(0, maxRequests - active.length) }
    },
  }
}
