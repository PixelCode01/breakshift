/**
 * Sliding-window in-memory rate limiter.
 */
export function isRateLimited(timestamps, nowMs, windowMs, maxRequests) {
  const cutoff = nowMs - windowMs;
  const recent = timestamps.filter((ts) => ts > cutoff);
  return recent.length >= maxRequests;
}

export function remainingQuota(timestamps, nowMs, windowMs, maxRequests) {
  const cutoff = nowMs - windowMs;
  const recentCount = timestamps.filter((ts) => ts > cutoff).length;
  const remaining = maxRequests - recentCount;
  return remaining > 0 ? remaining : 0;
}
