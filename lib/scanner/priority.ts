/**
 * Priority scoring for URL selection.
 * Higher score = higher priority (processed first).
 * BullMQ uses lower number = higher priority, so we invert at the end.
 */

const HIGH_PRIORITY_PATTERNS = [
  /^\/$/, // homepage
  /^\/(about|contact|help|support|faq)/i,
  /^\/(login|register|signup|sign-in|sign-up)/i,
  /^\/(checkout|cart|payment)/i,
  /^\/(products?|services?|pricing)/i,
  /^\/(accessibility|privacy|terms)/i,
];

const LOW_PRIORITY_PATTERNS = [
  /\/(tag|category|archive|page\/\d+)/i,
  /\.(pdf|zip|png|jpg|gif|svg|mp4|mp3)$/i,
  /\/(wp-content|wp-admin|wp-includes)/i,
  /\/(feed|rss|atom)/i,
];

interface PriorityInput {
  url: string;
  depth: number;
  inboundLinkCount?: number;
}

/**
 * Compute a priority score for a URL.
 * Returns a BullMQ priority value (lower = higher priority).
 */
export function computePriority(input: PriorityInput): number {
  let score = 50; // Base score

  const { url, depth, inboundLinkCount = 0 } = input;

  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return 50;
  }

  // Depth penalty: deeper pages get lower priority
  score -= depth * 5;

  // High-priority page types
  if (HIGH_PRIORITY_PATTERNS.some((p) => p.test(pathname))) {
    score += 20;
  }

  // Low-priority page types
  if (LOW_PRIORITY_PATTERNS.some((p) => p.test(pathname))) {
    score -= 15;
  }

  // Inbound link boost
  score += Math.min(inboundLinkCount * 2, 20);

  // Short URL bonus (simpler pages tend to be more important)
  if (pathname.split("/").filter(Boolean).length <= 2) {
    score += 10;
  }

  // URL length penalty
  if (url.length > 150) {
    score -= 5;
  }

  // Clamp to 1-100 range, then invert for BullMQ (1 = highest priority)
  const clamped = Math.max(1, Math.min(100, score));
  return 101 - clamped;
}

/**
 * Determine the URL pattern/template for sampling.
 * Groups URLs by their structural pattern (e.g., /blog/:slug, /products/:id).
 * Detects both numeric and string-based dynamic segments so that
 * near-identical template pages (e.g. /blog/post-one, /blog/post-two)
 * are grouped under the same pattern (/blog/:slug).
 */
export function getUrlPattern(url: string): string {
  try {
    const { pathname } = new URL(url);
    return pathname
      .split("/")
      .map((segment) => {
        if (!segment) return "";

        // Pure numeric IDs: /123
        if (/^\d+$/.test(segment)) return ":id";

        // UUIDs: /550e8400-e29b-41d4-a716-446655440000
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(segment)) return ":uuid";

        // MongoDB ObjectIds: 24-char hex
        if (/^[0-9a-f]{24}$/i.test(segment)) return ":objectId";

        // Date patterns: 2024-03-26, 2024_03_26, 20240326
        if (/^\d{4}[-_]?\d{2}[-_]?\d{2}$/.test(segment)) return ":date";

        // Hyphenated slugs (3+ chars, at least one hyphen between words):
        // my-first-post, blue-widget-v2, post-123-title
        if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/i.test(segment) && segment.length >= 4) return ":slug";

        // Underscored slugs: my_first_post, product_item_12
        if (/^[a-z0-9]+(?:_[a-z0-9]+)+$/i.test(segment) && segment.length >= 4) return ":slug";

        // Long mixed alphanumeric strings (likely hashes/tokens): a1b2c3d4e5f6
        if (/^[a-z0-9]{12,}$/i.test(segment) && /[a-z]/i.test(segment) && /\d/.test(segment)) return ":hash";

        // Base64url tokens (16+ chars with mixed case or special chars)
        if (/^[A-Za-z0-9_-]{16,}$/.test(segment) && /[A-Z]/.test(segment) && /[a-z]/.test(segment)) return ":token";

        return segment;
      })
      .join("/") || "/";
  } catch {
    return url;
  }
}

/** Maximum URLs to queue per structural pattern (used by seed + crawl workers). */
export const MAX_URLS_PER_PATTERN = 5;
