import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db/connection";
import { getRedisConnection } from "@/lib/queue/connection";
import mongoose from "mongoose";

export const dynamic = "force-dynamic";

export async function GET() {
  const checks: Record<string, string> = { status: "ok", db: "unknown", redis: "unknown" };
  let healthy = true;

  // Check MongoDB
  try {
    await connectDB();
    checks.db = mongoose.connection.readyState === 1 ? "ok" : "degraded";
    if (checks.db !== "ok") healthy = false;
  } catch {
    checks.db = "error";
    healthy = false;
  }

  // Check Redis
  try {
    const redis = getRedisConnection();
    await redis.ping();
    checks.redis = "ok";
  } catch {
    checks.redis = "error";
    healthy = false;
  }

  checks.status = healthy ? "ok" : "degraded";

  return NextResponse.json(checks, { status: healthy ? 200 : 503 });
}
