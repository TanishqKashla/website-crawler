import { crawl } from "@/lib/crawler";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  let body: { url?: string; maxPages?: number; maxDepth?: number };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { url, maxPages = 100, maxDepth = 3 } = body;

  if (!url || typeof url !== "string") {
    return Response.json({ error: "url is required" }, { status: 400 });
  }

  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return Response.json({ error: "URL must use http or https" }, { status: 400 });
    }
  } catch {
    return Response.json({ error: "Invalid URL" }, { status: 400 });
  }

  const clampedPages = Math.min(Math.max(1, Number(maxPages) || 100), 500);
  const clampedDepth = Math.min(Math.max(1, Number(maxDepth) || 3), 10);

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          /* stream closed */
        }
      };

      try {
        await crawl(url, clampedPages, clampedDepth, {
          onUrl(discoveredUrl, depth, pattern) {
            send("url", { url: discoveredUrl, depth, pattern });
          },
          onProgress(status) {
            send("progress", { status });
          },
          onComplete(stats) {
            send("complete", stats);
          },
          signal: req.signal,
        });
      } catch (err) {
        send("error", { message: err instanceof Error ? err.message : "Crawl failed" });
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
