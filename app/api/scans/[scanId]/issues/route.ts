import { NextRequest, NextResponse } from "next/server";
import { connectDB } from "@/lib/db/connection";
import { verifyAuth } from "@/lib/auth/middleware";
import { apiLimiter, rateLimitResponse } from "@/lib/ratelimit";
import { logger } from "@/lib/logger";
import mongoose from "mongoose";

// GET /api/scans/:scanId/issues — Get all issues with element-level details
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ scanId: string }> }
) {
  try {
    const user = await verifyAuth(req);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { success, reset } = await apiLimiter.limit(user.userId);
    if (!success) return rateLimitResponse(reset - Date.now());

    const { scanId } = await params;

    await connectDB();
    const Scan = mongoose.models.Scan;
    const PageResult = mongoose.models.PageResult;

    const scan = await Scan.findOne({ _id: scanId, orgId: user.orgId })
      .select("_id")
      .lean();
    if (!scan) {
      return NextResponse.json({ error: "Scan not found" }, { status: 404 });
    }

    const pages = await PageResult.find({ scanId })
      .select("url issues")
      .lean();

    // Flatten: group all nodes by ruleId, attach page URL to each node
    const ruleMap = new Map<
      string,
      {
        ruleId: string;
        impact: string;
        description: string;
        help: string;
        helpUrl: string;
        wcagTags: string[];
        nodes: { html: string; target: string[]; failureSummary: string; pageUrl: string }[];
      }
    >();

    for (const page of pages as { url: string; issues?: Array<{
      ruleId?: string; impact?: string; description?: string;
      help?: string; helpUrl?: string; wcagTags?: string[];
      nodes?: Array<{ html?: string; target?: string[]; failureSummary?: string }>;
    }> }[]) {
      if (!page.issues) continue;
      for (const issue of page.issues) {
        if (!issue.ruleId) continue;

        let entry = ruleMap.get(issue.ruleId);
        if (!entry) {
          entry = {
            ruleId: issue.ruleId,
            impact: issue.impact || "minor",
            description: issue.description || "",
            help: issue.help || "",
            helpUrl: issue.helpUrl || "",
            wcagTags: issue.wcagTags || [],
            nodes: [],
          };
          ruleMap.set(issue.ruleId, entry);
        }

        for (const node of issue.nodes || []) {
          entry.nodes.push({
            html: node.html || "",
            target: node.target || [],
            failureSummary: node.failureSummary || "",
            pageUrl: page.url,
          });
        }
      }
    }

    // Sort by impact severity then by node count
    const impactOrder: Record<string, number> = { critical: 0, serious: 1, moderate: 2, minor: 3 };
    const rules = Array.from(ruleMap.values()).sort((a, b) => {
      const d = (impactOrder[a.impact] ?? 4) - (impactOrder[b.impact] ?? 4);
      return d !== 0 ? d : b.nodes.length - a.nodes.length;
    });

    return NextResponse.json({ rules });
  } catch (error) {
    logger.error({ err: error }, "GET /api/scans/:scanId/issues error");
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
