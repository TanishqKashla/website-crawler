import { getRedisConnection } from "../queue/connection";

function visitedKey(scanId: string): string {
  return `visited:${scanId}`;
}

/**
 * Check if a normalized URL has already been visited for this scan.
 */
export async function isVisited(scanId: string, normalizedUrl: string): Promise<boolean> {
  const redis = getRedisConnection();
  return (await redis.sismember(visitedKey(scanId), normalizedUrl)) === 1;
}

/**
 * Mark a normalized URL as visited. Returns true if it was newly added.
 */
export async function markVisited(scanId: string, normalizedUrl: string): Promise<boolean> {
  const redis = getRedisConnection();
  return (await redis.sadd(visitedKey(scanId), normalizedUrl)) === 1;
}

/**
 * Get count of visited URLs for a scan.
 */
export async function getVisitedCount(scanId: string): Promise<number> {
  const redis = getRedisConnection();
  return redis.scard(visitedKey(scanId));
}

/**
 * Clean up visited set for a scan (call after scan completes).
 */
export async function clearVisited(scanId: string): Promise<void> {
  const redis = getRedisConnection();
  await redis.del(visitedKey(scanId));
}

// ── Pattern-budget tracking (prevents over-crawling same route templates) ────

function patternKey(scanId: string): string {
  return `patterns:${scanId}`;
}

/**
 * Atomically increment the counter for a URL pattern and return whether
 * the pattern is still within its budget.
 * Uses a Redis hash: patterns:{scanId} → { pattern: count }.
 */
export async function checkPatternBudget(
  scanId: string,
  pattern: string,
  maxPerPattern: number,
): Promise<boolean> {
  const redis = getRedisConnection();
  const count = await redis.hincrby(patternKey(scanId), pattern, 1);
  return count <= maxPerPattern;
}

/**
 * Initialize the pattern hash TTL (call once during seed phase).
 */
export async function initPatternTracking(scanId: string): Promise<void> {
  const redis = getRedisConnection();
  // Set TTL to 2h (same as other scan keys). EXPIRE on a non-existent key
  // is a no-op, but the first HINCRBY call will create it, so we also call
  // this after the seed worker's sampling loop to ensure TTL is set.
  await redis.expire(patternKey(scanId), 7_200);
}

/**
 * Clean up pattern tracking hash for a scan.
 */
export async function clearPatterns(scanId: string): Promise<void> {
  const redis = getRedisConnection();
  await redis.del(patternKey(scanId));
}
