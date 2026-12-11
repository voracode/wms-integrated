/**
 * Retry timing for webhook deliveries: exponential back-off with jitter.
 *
 *   attempt 1 failed → wait ≈ base, attempt 2 failed → ≈ 2 × base, 3 → ≈ 4 × base … never more than `maxMs`.
 *
 * ±20 % jitter keeps a thousand deliveries that failed together (a partner outage) from all retrying in the same
 * second and knocking the partner over again as soon as it comes back.
 */
export function backoffDelayMs(failedAttempts: number, baseMs: number, maxMs: number, random: () => number = Math.random): number {
  const exponent = Math.max(0, Math.min(failedAttempts, 60) - 1);
  const nominal = Math.min(maxMs, baseMs * 2 ** exponent);
  const jitter = 0.8 + random() * 0.4;
  return Math.max(1, Math.min(maxMs, Math.round(nominal * jitter)));
}
