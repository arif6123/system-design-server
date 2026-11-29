import { Injectable } from '@nestjs/common';
import { RedisService } from '../redis/redis.service.js';

interface WindowRecord {
  count: number;   // How many requests this user made in the current 10s box
  resetAt: number; // Exact clock time (in ms) when this 10s box expires
}

@Injectable()
export class RateLimitLabService {
  private readonly LIMIT = 5;           // Max 5 requests allowed
  private readonly WINDOW_MS = 10_000;  // Inside every 10-second time box (10,000 ms)

  // A simple notebook in THIS server's own memory (Server 2 CANNOT see this!)
  private readonly fixedWindows = new Map<string, WindowRecord>();

  // Sliding Window notebook in THIS server's own memory (Server 2 CANNOT see this!)
  private readonly slidingWindows = new Map<string, number[]>();

  // Shared Redis connection: BOTH Server 1 (port 3000) and Server 2 (port 3001)
  // talk to the EXACT SAME Redis container ("REDIS_HOST: redis" in docker-compose.yml)
  constructor(private readonly redis: RedisService) {}

  checkFixedWindow(userId = 'guest') {
    const now = Date.now();
    const record = this.fixedWindows.get(userId);

    // Case 1: New user OR their old 10-second box already finished -> start a fresh box at count = 1
    if (!record || now >= record.resetAt) {
      const fresh: WindowRecord = {
        count: 1,
        resetAt: now + this.WINDOW_MS,
      };
      this.fixedWindows.set(userId, fresh);

      return {
        allowed: true,
        limit: this.LIMIT,
        remaining: this.LIMIT - 1,
        resetInSeconds: Math.ceil(this.WINDOW_MS / 1000),
      };
    }

    // Case 2: Still inside the same 10-second box -> add 1 to their tally
    record.count += 1;
    const remaining = Math.max(this.LIMIT - record.count, 0);
    const resetInSeconds = Math.max(Math.ceil((record.resetAt - now) / 1000), 1);

    return {
      allowed: record.count <= this.LIMIT, // true for 1..5, false for 6+
      limit: this.LIMIT,
      remaining,
      resetInSeconds,
    };
  }

  checkSlidingWindow(userId = 'guest') {
    const now = Date.now();
    const windowStart = now - this.WINDOW_MS; // 10 seconds ago from RIGHT NOW

    // 1. Keep ONLY visits that happened inside the last 10 seconds (cross off old ones)
    const existing = this.slidingWindows.get(userId) ?? [];
    const recentVisits = existing.filter((timestamp) => timestamp > windowStart);

    // 2. Already 5 visits in the last 10 seconds -> BLOCK!
    if (recentVisits.length >= this.LIMIT) {
      const oldestVisit = recentVisits[0];
      const resetInSeconds = Math.max(
        Math.ceil((oldestVisit + this.WINDOW_MS - now) / 1000),
        1,
      );
      this.slidingWindows.set(userId, recentVisits);

      return {
        allowed: false,
        limit: this.LIMIT,
        remaining: 0,
        resetInSeconds,
        recentRequestsInLast10s: recentVisits.length,
      };
    }

    // 3. Fewer than 5 visits -> ALLOW and record this visit's exact clock time
    recentVisits.push(now);
    this.slidingWindows.set(userId, recentVisits);

    const oldestVisit = recentVisits[0];
    const resetInSeconds = Math.max(
      Math.ceil((oldestVisit + this.WINDOW_MS - now) / 1000),
      1,
    );

    return {
      allowed: true,
      limit: this.LIMIT,
      remaining: this.LIMIT - recentVisits.length,
      resetInSeconds,
      recentRequestsInLast10s: recentVisits.length,
    };
  }

  // =========================================================================
  // STEP 3: DISTRIBUTED SLIDING WINDOW (SHARED REDIS BOARD FOR MANY SERVERS)
  // =========================================================================
  // How Server 1 and Server 2 stay in sync when a user switches doors:
  // - User visits Server 1 (localhost:3000) -> Server 1 writes the visit time
  //   into the shared Redis clipboard: "ratelimit:sliding:bob".
  // - Next second, user switches to Server 2 (localhost:3001) -> Server 2
  //   connects to the SAME Redis container (via REDIS_HOST=redis in docker-compose.yml)
  //   and reads the EXACT SAME clipboard "ratelimit:sliding:bob"!
  // - So Server 2 immediately sees Server 1's visits and enforces the same 5-request cap!
  async checkRedisSlidingWindow(userId = 'guest') {
    const key = `ratelimit:sliding:${userId}`; // Shared clipboard name in Redis
    const now = Date.now();
    const windowStart = now - this.WINDOW_MS;  // 10 seconds ago from RIGHT NOW
    const server = process.env.SERVER_NAME || 'server-1'; // Tells you which door answered

    // 1. Erase old visits (>10 seconds ago) from the shared Redis clipboard
    await this.redis.zremrangebyscore(key, 0, windowStart);

    // 2. Count how many visits are STILL on the shared clipboard (from ALL servers combined!)
    const currentCount = await this.redis.zcard(key);

    if (currentCount >= this.LIMIT) {
      // Look at the oldest visit on the clipboard so we know exact seconds until 1 slot frees up
      const oldest = await this.redis.zrange(key, 0, 0, 'WITHSCORES');
      const oldestTime = oldest[1] ? Number(oldest[1]) : now;
      const resetInSeconds = Math.max(
        Math.ceil((oldestTime + this.WINDOW_MS - now) / 1000),
        1,
      );

      return {
        allowed: false,
        server,
        limit: this.LIMIT,
        remaining: 0,
        resetInSeconds,
        recentRequestsInLast10s: currentCount,
      };
    }

    // 3. Under the limit -> write this visit's time on the shared Redis clipboard
    //    (random suffix makes every visit unique even if 2 arrive in the exact same millisecond)
    const uniqueMember = `${now}-${Math.random().toString(36).slice(2, 8)}`;
    await this.redis.zadd(key, now, uniqueMember);

    // 4. Auto-delete this clipboard if the user stops visiting for 10 seconds (saves RAM)
    await this.redis.pexpire(key, this.WINDOW_MS);

    const oldest = await this.redis.zrange(key, 0, 0, 'WITHSCORES');
    const oldestTime = oldest[1] ? Number(oldest[1]) : now;
    const resetInSeconds = Math.max(
      Math.ceil((oldestTime + this.WINDOW_MS - now) / 1000),
      1,
    );

    return {
      allowed: true,
      server,
      limit: this.LIMIT,
      remaining: this.LIMIT - (currentCount + 1),
      resetInSeconds,
      recentRequestsInLast10s: currentCount + 1,
    };
  }
}
