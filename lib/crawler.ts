import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

// ── URL Normalization ──────────────────────────────────────────────────────

const NOISE_PARAMS = new Set([
  // ── Marketing / analytics trackers ──
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
  "fbclid", "gclid", "gclsrc", "dclid", "msclkid",
  "mc_cid", "mc_eid", "ref", "source", "campaign",
  // ── Pagination / sorting ──
  "page", "p", "pg", "offset", "cursor", "after", "before",
  "limit", "per_page", "pagesize", "count", "size",
  "sort", "order", "orderby", "sortby", "dir", "direction",
  "reversePaginate",
  // ── CMS listing filters (same index page, different slice) ──
  "author", "category", "tag", "label", "type", "format",
  "month", "year",
]);

const NON_HTML_EXT =
  /\.(pdf|zip|docx?|xlsx?|pptx?|png|jpe?g|gif|webp|svg|ico|mp4|mp3|wav|ogg|woff2?|ttf|eot|css|js|json|xml|rss|atom|txt|csv|gz|tar)$/i;

export function normalizeUrl(rawUrl: string, baseUrl?: string): string {
  let url: URL;
  try {
    url = new URL(rawUrl, baseUrl);
  } catch {
    return rawUrl;
  }
  if (!["http:", "https:"].includes(url.protocol)) return rawUrl;

  url.hash = "";

  const keysToDelete: string[] = [];
  url.searchParams.forEach((_, key) => {
    if (NOISE_PARAMS.has(key.toLowerCase())) keysToDelete.push(key);
  });
  keysToDelete.forEach((k) => url.searchParams.delete(k));
  url.searchParams.sort();

  let pathname = url.pathname;
  pathname = pathname.replace(/\/index\.(html?|php)$/i, "/");
  if (pathname !== "/") pathname = pathname.replace(/\/+$/, "");
  pathname = pathname.replace(/\/\/+/g, "/");
  url.pathname = pathname;

  if (
    (url.protocol === "http:" && url.port === "80") ||
    (url.protocol === "https:" && url.port === "443")
  ) {
    url.port = "";
  }

  if (url.hostname.startsWith("www.")) {
    url.hostname = url.hostname.slice(4);
  }

  return url.toString();
}

function bareHost(hostname: string): string {
  return hostname.startsWith("www.") ? hostname.slice(4) : hostname;
}

function isSameDomain(url: string, baseUrl: string): boolean {
  try {
    return bareHost(new URL(url).hostname) === bareHost(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

function isScannableUrl(url: string): boolean {
  try {
    return !NON_HTML_EXT.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

// ── Pattern Detection ──────────────────────────────────────────────────────

export function getUrlPattern(url: string): string {
  try {
    const { pathname } = new URL(url);
    return (
      pathname
        .split("/")
        .map((seg) => {
          if (!seg) return "";
          if (/^\d+$/.test(seg)) return ":id";
          if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg)) return ":uuid";
          if (/^[0-9a-f]{24}$/i.test(seg)) return ":objectId";
          if (/^\d{4}[-_]?\d{2}[-_]?\d{2}$/.test(seg)) return ":date";
          // Slugs: starts with alphanumeric, 4+ chars of [a-z0-9_-], contains
          // at least one separator and one letter.  Handles CMS patterns like
          // trailing hyphens (india-valuation-) and double-hyphen IDs
          // (future-outlook--j359p-72zmd).
          if (/^[a-z0-9][a-z0-9_-]{2,}$/i.test(seg) && /[-_]/.test(seg) && /[a-z]/i.test(seg))
            return ":slug";
          if (/^[a-z0-9]{12,}$/i.test(seg) && /[a-z]/i.test(seg) && /\d/.test(seg)) return ":hash";
          if (/^[A-Za-z0-9_-]{16,}$/.test(seg) && /[A-Z]/.test(seg) && /[a-z]/.test(seg))
            return ":token";
          return seg;
        })
        .join("/") || "/"
    );
  } catch {
    return url;
  }
}

const MAX_URLS_PER_PATTERN = 5;

// ── Sitemap / robots.txt Discovery ─────────────────────────────────────────

const FETCH_HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; SiteCrawler/1.0)",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

async function parseRobotsTxt(
  baseUrl: string,
): Promise<{ sitemaps: string[]; disallowed: string[] }> {
  const sitemaps: string[] = [];
  const disallowed: string[] = [];
  try {
    const res = await fetch(new URL("/robots.txt", baseUrl).toString(), {
      headers: FETCH_HEADERS,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { sitemaps, disallowed };
    const text = await res.text();
    let inRelevantBlock = true;
    for (const rawLine of text.split("\n")) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      if (line.toLowerCase().startsWith("user-agent:")) {
        inRelevantBlock = line.slice(11).trim() === "*";
        continue;
      }
      if (line.toLowerCase().startsWith("sitemap:")) {
        sitemaps.push(line.slice(8).trim());
        continue;
      }
      if (inRelevantBlock && line.toLowerCase().startsWith("disallow:")) {
        const path = line.slice(9).trim();
        if (path) disallowed.push(path);
      }
    }
  } catch {
    /* robots.txt unavailable */
  }
  return { sitemaps, disallowed };
}

function extractLoc(raw: string): string {
  return raw
    .replace(/<loc[^>]*>/gi, "")
    .replace(/<\/loc>/gi, "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .trim();
}

async function parseSitemap(sitemapUrl: string, maxUrls: number, depth = 0): Promise<string[]> {
  if (depth > 3) return [];
  const urls: string[] = [];
  try {
    const res = await fetch(sitemapUrl, {
      headers: FETCH_HEADERS,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return urls;
    const text = await res.text();
    const locMatches = text.match(/<loc[\s>][\s\S]*?<\/loc>/gi) ?? [];
    if (text.includes("<sitemapindex")) {
      for (const match of locMatches) {
        if (urls.length >= maxUrls) break;
        const childUrl = extractLoc(match);
        if (!childUrl) continue;
        const childUrls = await parseSitemap(childUrl, maxUrls - urls.length, depth + 1);
        urls.push(...childUrls);
      }
    } else {
      for (const match of locMatches) {
        if (urls.length >= maxUrls) break;
        const loc = extractLoc(match);
        if (loc) urls.push(loc);
      }
    }
  } catch {
    /* sitemap fetch failed */
  }
  return urls;
}

function isDisallowed(urlPath: string, disallowedPaths: string[]): boolean {
  for (const rule of disallowedPaths) {
    if (rule === "/") return true;
    if (urlPath.startsWith(rule)) return true;
  }
  return false;
}

// ── Browser Link Extraction ────────────────────────────────────────────────

const PAGE_TIMEOUT = 30_000;

async function extractLinks(page: Page, baseUrl: string): Promise<string[]> {
  try {
    const links = await page.evaluate((base: string) => {
      const hrefs: string[] = [];
      document.querySelectorAll("a[href]").forEach((a) => {
        const href = a.getAttribute("href");
        if (!href) return;
        if (
          href.startsWith("#") ||
          href.startsWith("mailto:") ||
          href.startsWith("tel:") ||
          href.startsWith("javascript:")
        )
          return;
        try {
          hrefs.push(new URL(href, base).toString());
        } catch {
          /* invalid URL */
        }
      });
      return hrefs;
    }, baseUrl);
    return [...new Set(links)];
  } catch {
    return [];
  }
}

// ── Main Crawler ───────────────────────────────────────────────────────────

export interface CrawlCallbacks {
  onUrl: (url: string, depth: number, pattern: string) => void;
  onProgress: (status: string) => void;
  onComplete: (stats: CrawlStats) => void;
  signal?: AbortSignal;
}

export interface CrawlStats {
  totalUrls: number;
  pagesScanned: number;
  patterns: Record<string, number>;
  sitemapFound: boolean;
  durationMs: number;
}

/**
 * Try to add a URL to the discovered set. Returns true if it's new and passes
 * all filters (same domain, scannable, not disallowed, within pattern budget).
 */
function tryAdd(
  normalized: string,
  targetUrl: string,
  disallowed: string[],
  visited: Set<string>,
  patternCounts: Map<string, number>,
  maxPages: number,
): boolean {
  if (visited.size >= maxPages) return false;
  if (!isSameDomain(normalized, targetUrl)) return false;
  if (!isScannableUrl(normalized)) return false;
  if (visited.has(normalized)) return false;
  try {
    if (isDisallowed(new URL(normalized).pathname, disallowed)) return false;
  } catch {
    return false;
  }
  const pattern = getUrlPattern(normalized);
  if (pattern !== "/") {
    const count = patternCounts.get(pattern) ?? 0;
    if (count >= MAX_URLS_PER_PATTERN) return false;
    patternCounts.set(pattern, count + 1);
  }
  visited.add(normalized);
  return true;
}

export async function crawl(
  targetUrl: string,
  maxPages: number,
  maxDepth: number,
  cb: CrawlCallbacks,
): Promise<void> {
  const start = Date.now();
  const visited = new Set<string>();
  const patternCounts = new Map<string, number>();
  const queue: Array<[string, number]> = []; // [url, depth]

  // ── Phase 1: Sitemap discovery ───────────────────────────────────────────
  cb.onProgress("Checking robots.txt and sitemaps...");
  const { sitemaps, disallowed } = await parseRobotsTxt(targetUrl);
  let sitemapFound = false;

  const ingestSitemapUrls = (urls: string[]) => {
    for (const u of urls) {
      if (cb.signal?.aborted || visited.size >= maxPages) break;
      const n = normalizeUrl(u);
      if (tryAdd(n, targetUrl, disallowed, visited, patternCounts, maxPages)) {
        queue.push([n, 0]);
        cb.onUrl(n, 0, getUrlPattern(n));
      }
    }
  };

  for (const sitemapUrl of sitemaps) {
    if (cb.signal?.aborted || visited.size >= maxPages) break;
    const urls = await parseSitemap(sitemapUrl, maxPages * 2);
    if (urls.length > 0) sitemapFound = true;
    ingestSitemapUrls(urls);
  }

  if (!sitemapFound) {
    const urls = await parseSitemap(new URL("/sitemap.xml", targetUrl).toString(), maxPages * 2);
    if (urls.length > 0) sitemapFound = true;
    ingestSitemapUrls(urls);
  }

  // Always include the base URL
  const normalizedBase = normalizeUrl(targetUrl);
  if (!visited.has(normalizedBase)) {
    visited.add(normalizedBase);
    queue.push([normalizedBase, 0]);
    cb.onUrl(normalizedBase, 0, "/");
  }

  // ── Phase 2: BFS with Playwright ─────────────────────────────────────────
  cb.onProgress("Launching browser for link discovery...");
  let browser: Browser | null = null;
  let pagesScanned = 0;

  try {
    browser = await chromium.launch({
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
      ],
    });

    while (queue.length > 0 && !cb.signal?.aborted) {
      const [url, depth] = queue.shift()!;
      if (depth >= maxDepth) continue;
      if (visited.size >= maxPages && pagesScanned > 0) break;

      cb.onProgress(`Scanning page ${pagesScanned + 1}: ${url}`);

      let context: BrowserContext | null = null;
      try {
        context = await browser.newContext({
          viewport: { width: 1280, height: 720 },
          userAgent:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          ignoreHTTPSErrors: true,
        });

        await context.route("**/*", (route) => {
          const type = route.request().resourceType();
          if (["image", "font", "media", "stylesheet"].includes(type)) return route.abort();
          return route.continue();
        });

        const page = await context.newPage();
        try {
          await page.goto(url, { waitUntil: "load", timeout: PAGE_TIMEOUT });
        } catch {
          try {
            await page.goto(url, { waitUntil: "domcontentloaded", timeout: PAGE_TIMEOUT });
            await page.waitForTimeout(1_000);
          } catch {
            /* partial content is fine */
          }
        }

        pagesScanned++;
        const rawLinks = await extractLinks(page, url);
        await page.close().catch(() => {});

        for (const link of rawLinks) {
          if (visited.size >= maxPages || cb.signal?.aborted) break;
          const normalized = normalizeUrl(link, targetUrl);
          if (tryAdd(normalized, targetUrl, disallowed, visited, patternCounts, maxPages)) {
            cb.onUrl(normalized, depth + 1, getUrlPattern(normalized));
            if (depth + 1 < maxDepth) {
              queue.push([normalized, depth + 1]);
            }
          }
        }
      } catch {
        /* page-level failure — continue with next URL */
      } finally {
        if (context) await context.close().catch(() => {});
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
  }

  // ── Done ─────────────────────────────────────────────────────────────────
  const patterns: Record<string, number> = {};
  for (const [k, v] of patternCounts) patterns[k] = v;

  cb.onComplete({
    totalUrls: visited.size,
    pagesScanned,
    patterns,
    sitemapFound,
    durationMs: Date.now() - start,
  });
}
