import { getRedisConnection } from "./queue/connection";
import { NextResponse } from "next/server";

const LUA_SLIDING_WINDOW = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local maxRequests = tonumber(ARGV[3])
local member = ARGV[4]

local windowStart = now - windowMs

redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)
local count = redis.call('ZCARD', key)

if count < maxRequests then
  redis.call('ZADD', key, now, member)
  redis.call('PEXPIRE', key, windowMs)
  return {1, now + windowMs}
else
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local reset = tonumber(oldest[2]) + windowMs
  return {0, reset}
end
`;

class SlidingWindowRateLimiter {
  private prefix: string;
  private maxRequests: number;
  private windowMs: number;

  constructor(opts: { prefix: string; maxRequests: number; windowMs: number }) {
    this.prefix = opts.prefix;
    this.maxRequests = opts.maxRequests;
    this.windowMs = opts.windowMs;
  }

  async limit(identifier: string): Promise<{ success: boolean; reset: number }> {
    const redis = getRedisConnection();
    const key = `${this.prefix}:${identifier}`;
    const now = Date.now();
    const member = `${now}:${Math.random().toString(36).slice(2, 8)}`;

    const result = (await redis.eval(
      LUA_SLIDING_WINDOW,
      1,
      key,
      now,
      this.windowMs,
      this.maxRequests,
      member,
    )) as [string | number, string | number];

    return {
      success: Number(result[0]) === 1,
      reset: Number(result[1]),
    };
  }
}

// Auth routes: 10 requests per 60 seconds per IP
export const authLimiter = new SlidingWindowRateLimiter({
  prefix: "rl:auth",
  maxRequests: 10,
  windowMs: 60_000,
});

// Scan creation: 5 requests per 60 seconds per user
export const scanLimiter = new SlidingWindowRateLimiter({
  prefix: "rl:scan",
  maxRequests: 5,
  windowMs: 60_000,
});

// General API: 60 requests per 60 seconds per IP
export const apiLimiter = new SlidingWindowRateLimiter({
  prefix: "rl:api",
  maxRequests: 60,
  windowMs: 60_000,
});

export function rateLimitResponse(resetMs: number) {
  return NextResponse.json(
    { error: "Too many requests. Please try again later." },
    {
      status: 429,
      headers: { "Retry-After": String(Math.ceil(resetMs / 1000)) },
    }
  );
}
