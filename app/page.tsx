"use client";

import { useState, useRef, useCallback } from "react";

interface CrawlStats {
  totalUrls: number;
  pagesScanned: number;
  patterns: Record<string, number>;
  sitemapFound: boolean;
  durationMs: number;
}

export default function Home() {
  const [url, setUrl] = useState("");
  const [maxPages, setMaxPages] = useState(100);
  const [maxDepth, setMaxDepth] = useState(3);

  const [crawling, setCrawling] = useState(false);
  const [status, setStatus] = useState("");
  const [urls, setUrls] = useState<string[]>([]);
  const [stats, setStats] = useState<CrawlStats | null>(null);
  const [error, setError] = useState("");

  const abortRef = useRef<AbortController | null>(null);

  const startCrawl = useCallback(async () => {
    if (!url.trim()) return;

    setCrawling(true);
    setUrls([]);
    setStats(null);
    setError("");
    setStatus("Starting crawl...");

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch("/api/crawl", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim(), maxPages, maxDepth }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        setError(data.error || `HTTP ${res.status}`);
        setCrawling(false);
        return;
      }

      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        let eventType = "";
        for (const line of lines) {
          if (line.startsWith("event: ")) {
            eventType = line.slice(7);
          } else if (line.startsWith("data: ") && eventType) {
            try {
              const data = JSON.parse(line.slice(6));
              if (eventType === "url") {
                setUrls((prev) => [...prev, data.url]);
              } else if (eventType === "progress") {
                setStatus(data.status);
              } else if (eventType === "complete") {
                setStats(data);
                setStatus("");
              } else if (eventType === "error") {
                setError(data.message);
              }
            } catch {
              /* malformed SSE data */
            }
            eventType = "";
          }
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setStatus("Crawl stopped.");
      } else {
        setError(err instanceof Error ? err.message : "Connection failed");
      }
    } finally {
      setCrawling(false);
      abortRef.current = null;
    }
  }, [url, maxPages, maxDepth]);

  const stopCrawl = () => {
    abortRef.current?.abort();
  };

  const downloadTxt = () => {
    const text = urls.join("\n");
    const blob = new Blob([text], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    try {
      a.download = `${new URL(url).hostname}-urls.txt`;
    } catch {
      a.download = "crawled-urls.txt";
    }
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const formatDuration = (ms: number) => {
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
  };

  return (
    <div className="min-h-screen bg-zinc-50 flex items-start justify-center px-4 pt-16 pb-20">
      <div className="w-full max-w-2xl space-y-6">
        {/* Header */}
        <div>
          <h1 className="text-2xl font-bold text-zinc-900 tracking-tight">Website Crawler</h1>
          <p className="text-sm text-zinc-500 mt-1">
            Discover, deduplicate, and download all links from any website.
          </p>
        </div>

        {/* Input Form */}
        <div className="bg-white rounded-xl border border-zinc-200 p-5 space-y-4 shadow-sm">
          <div>
            <label htmlFor="url" className="block text-sm font-medium text-zinc-700 mb-1.5">
              Website URL
            </label>
            <input
              id="url"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com"
              disabled={crawling}
              onKeyDown={(e) => e.key === "Enter" && !crawling && startCrawl()}
              className="w-full rounded-lg border border-zinc-300 px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-zinc-900 focus:border-transparent disabled:opacity-50 disabled:bg-zinc-50"
            />
          </div>

          <div className="flex gap-4">
            <div className="flex-1">
              <label htmlFor="maxPages" className="block text-xs font-medium text-zinc-500 mb-1">
                Max Pages
              </label>
              <input
                id="maxPages"
                type="number"
                value={maxPages}
                onChange={(e) => setMaxPages(Number(e.target.value) || 100)}
                min={1}
                max={500}
                disabled={crawling}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900 focus:border-transparent disabled:opacity-50 disabled:bg-zinc-50"
              />
            </div>
            <div className="flex-1">
              <label htmlFor="maxDepth" className="block text-xs font-medium text-zinc-500 mb-1">
                Max Depth
              </label>
              <input
                id="maxDepth"
                type="number"
                value={maxDepth}
                onChange={(e) => setMaxDepth(Number(e.target.value) || 3)}
                min={1}
                max={10}
                disabled={crawling}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900 focus:border-transparent disabled:opacity-50 disabled:bg-zinc-50"
              />
            </div>
          </div>

          <div className="flex gap-3">
            <button
              onClick={startCrawl}
              disabled={crawling || !url.trim()}
              className="flex-1 rounded-lg bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-800 focus:outline-none focus:ring-2 focus:ring-zinc-900 focus:ring-offset-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {crawling ? "Crawling..." : "Start Crawl"}
            </button>
            {crawling && (
              <button
                onClick={stopCrawl}
                className="rounded-lg border border-zinc-300 px-4 py-2.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 focus:outline-none focus:ring-2 focus:ring-zinc-900 focus:ring-offset-2 transition-colors"
              >
                Stop
              </button>
            )}
          </div>
        </div>

        {/* Error */}
        {error && (
          <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {/* Progress */}
        {crawling && status && (
          <div className="text-sm text-zinc-500 truncate">
            <span className="inline-block w-2 h-2 bg-zinc-400 rounded-full animate-pulse mr-2 align-middle" />
            {status}
          </div>
        )}

        {/* Results */}
        {urls.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-zinc-900">
                Discovered URLs ({urls.length})
              </h2>
              <button
                onClick={downloadTxt}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 focus:outline-none focus:ring-2 focus:ring-zinc-900 focus:ring-offset-2 transition-colors shadow-sm"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                  />
                </svg>
                Download .txt
              </button>
            </div>

            <div className="bg-white rounded-xl border border-zinc-200 shadow-sm overflow-hidden">
              <div className="max-h-96 overflow-y-auto">
                <ul className="divide-y divide-zinc-100">
                  {urls.map((u, i) => (
                    <li key={i} className="flex items-center gap-3 px-4 py-2.5 hover:bg-zinc-50">
                      <span className="text-xs text-zinc-400 tabular-nums w-6 text-right shrink-0">
                        {i + 1}
                      </span>
                      <a
                        href={u}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm text-zinc-700 hover:text-zinc-900 truncate"
                      >
                        {u}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}

        {/* Stats */}
        {stats && (
          <div className="bg-white rounded-xl border border-zinc-200 p-4 shadow-sm">
            <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-zinc-600">
              <span>
                <span className="font-medium text-zinc-900">{stats.totalUrls}</span> URLs found
              </span>
              <span>
                <span className="font-medium text-zinc-900">{stats.pagesScanned}</span> pages
                scanned
              </span>
              <span>
                <span className="font-medium text-zinc-900">
                  {formatDuration(stats.durationMs)}
                </span>{" "}
                elapsed
              </span>
              <span>
                Sitemap{" "}
                <span className="font-medium text-zinc-900">
                  {stats.sitemapFound ? "found" : "not found"}
                </span>
              </span>
              <span>
                <span className="font-medium text-zinc-900">
                  {Object.keys(stats.patterns).length}
                </span>{" "}
                URL patterns
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
