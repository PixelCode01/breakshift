/**
 * Retry scheduling with exponential backoff.
 */
export function shouldRetry(attempt, maxAttempts, statusCode) {
  if (attempt >= maxAttempts) {
    return false;
  }
  if (statusCode === 429) {
    return true;
  }
  return statusCode >= 500 && statusCode < 600;
}

export function backoffDelayMs(attempt, baseMs = 100, maxMs = 5000) {
  if (attempt <= 0) {
    return baseMs;
  }
  const delay = baseMs * 2 ** attempt;
  return delay > maxMs ? maxMs : delay;
}
