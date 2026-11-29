import { Injectable } from "@nestjs/common";
import { PrismaService } from "src/prisma/prisma.service";
import { RedisService } from "src/redis/redis.service";




// why in service file we use @Injectable() decorator?
// ans: The `@Injectable()` decorator in a service file is used to indicate that the class can be managed by the NestJS dependency injection system. When you decorate a class with `@Injectable()`, it allows NestJS to create an instance of that class and inject it into other classes (like controllers or other services) where it is needed.
@Injectable()
export class CacheLabService {
    private readonly STATS_CACHE_KEY = 'posts:category-stats'; // Cache key for storing category stats in Redis
    private readonly LOCK_KEY = 'lock:posts:category-stats'; // The "Already ordered!" note on the fridge
    private readonly TTL_SECONDS  = 30; // 30 seconds

    // The constructor is used to inject the PrismaService and RedisService into the CacheLabService class. This allows the service to access the database and Redis cache for its operations.
    // what is constructor ? ans: In TypeScript (and JavaScript), a constructor is a special method that is called when an instance of a class is created. It is used to initialize the object's properties and set up any necessary dependencies. In the context of the `CacheLabService` class, the constructor is used to inject instances of `PrismaService` and `RedisService`, allowing the service to interact with the database and Redis cache. The `private readonly` keywords indicate that these dependencies are private to the class and cannot be modified after they are set in the constructor.
    // what actually mean here instance? ans: In this context, an "instance" refers to a specific object created from a class. When you create an instance of a class, you are creating a unique object that has its own properties and methods defined by that class. For example, when the `CacheLabService` class is instantiated, it creates an instance of that service, which can then be used to call its methods and access its properties. Each time you create a new instance of a class, it is a separate object with its own state and behavior.
    constructor(
        private readonly prisma: PrismaService,
        private readonly redis: RedisService
    ){}

    async getCategoryStats() {
        const start = performance.now();

        // 1. Check Redis first (Cache-Aside)
        const cached = await this.redis.get(this.STATS_CACHE_KEY); // Check if the category stats are already cached in Redis

        if(cached) {
            const ttlRemainingSeconds = await this.redis.ttl(this.STATS_CACHE_KEY);
            return {
                source: 'redis',
                cacheStatus: 'HIT',
                duration: Number((performance.now() - start).toFixed(2)),
                ttlRemainingSeconds,
                data: JSON.parse(cached)
            }
        }

        // 2. Cache MISS -> Run heavy aggregation on PosgreSQL (100k posts)
        const stats = await this.prisma.post.groupBy({
            by: ['category'],
            _count: { id: true },
            _sum: { views: true },
            _avg: { views: true },
            _max: { views: true },
            });
        

            // 3. Save result in Redis with 30-second TTL
            await this.redis.set(
                this.STATS_CACHE_KEY,
                JSON.stringify(stats),
                'EX',
                this.TTL_SECONDS,
            )
        return {
            source: 'database',
            cacheStatus: 'MISS',
            duration: Number((performance.now() - start).toFixed(2)),
            ttlRemainingSeconds: this.TTL_SECONDS,
            data: stats
        }
    }

    async updatePostViews(postId: number, views: number, invalidateCache = true) {
        // 1. Update the real data in PostgreSQL
        const updatedPost = await this.prisma.post.update({
            where: { id: postId },
            data: { views },
        });

        // 2. Optionally invalidate (delete) the cached stats in Redis
        let cacheInvalidated = false;
        if (invalidateCache) {
            const deletedCount = await this.redis.del(this.STATS_CACHE_KEY);
            cacheInvalidated = deletedCount > 0;
        }

        return {
            updatedPost: {
                id: updatedPost.id,
                category: updatedPost.category,
                views: updatedPost.views,
            },
            invalidateCacheRequested: invalidateCache,
            cacheKeyDeleted: cacheInvalidated,
            nextStep: invalidateCache
                ? 'Call GET /cache-lab/stats -> you will see Cache MISS with FRESH views!'
                : 'Call GET /cache-lab/stats -> you will see Cache HIT with STALE (old) views!',
        };
    }

    private sleep(ms: number) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    private async getStatsWithLock(counter: { dbHits: number }): Promise<any> {
        // 1. Open the fridge (check Redis)
        const cached = await this.redis.get(this.STATS_CACHE_KEY);
        if (cached) return JSON.parse(cached);

        // 2. Fridge is empty -> try to stick the "Already ordered!" note on the door
        //    NX = only succeeds if no note exists yet (ONLY 1 roommate wins!)
        //    PX 5000 = auto-remove note after 5s in case the winner crashes
        const gotLock = await this.redis.set(this.LOCK_KEY, '1', 'PX', 5000, 'NX');

        if (gotLock === 'OK') {
            try {
                // Winner: call the Pizza Shop (PostgreSQL) ONCE
                counter.dbHits += 1;
                const stats = await this.prisma.post.groupBy({
                    by: ['category'],
                    _count: { id: true },
                    _sum: { views: true },
                    _avg: { views: true },
                    _max: { views: true },
                });

                // Put the pizza in the fridge (Redis) for 30s
                await this.redis.set(
                    this.STATS_CACHE_KEY,
                    JSON.stringify(stats),
                    'EX',
                    this.TTL_SECONDS,
                );
                return stats;
            } finally {
                // Remove the note from the fridge door
                await this.redis.del(this.LOCK_KEY);
            }
        }

        // 3. Other roommates saw the note -> wait 50ms, then check the fridge again
        await this.sleep(50);
        return this.getStatsWithLock(counter);
    }

    async testCacheStampede(concurrency = 20) {
        const safeConcurrency = Math.min(Math.max(concurrency, 2), 100);

        // --- PART A: WITHOUT LOCK (All roommates order pizza at once!) ---
        await this.redis.del(this.STATS_CACHE_KEY);
        const noLockCounter = { dbHits: 0 };
        const noLockStart = performance.now();

        await Promise.all(
            Array.from({ length: safeConcurrency }, async () => {
                const cached = await this.redis.get(this.STATS_CACHE_KEY);
                if (cached) return JSON.parse(cached);

                noLockCounter.dbHits += 1;
                const stats = await this.prisma.post.groupBy({
                    by: ['category'],
                    _count: { id: true },
                    _sum: { views: true },
                    _avg: { views: true },
                    _max: { views: true },
                });
                await this.redis.set(
                    this.STATS_CACHE_KEY,
                    JSON.stringify(stats),
                    'EX',
                    this.TTL_SECONDS,
                );
                return stats;
            }),
        );
        const noLockMs = Number((performance.now() - noLockStart).toFixed(2));

        // --- PART B: WITH REDIS LOCK (Only 1 roommate orders pizza!) ---
        await this.redis.del(this.STATS_CACHE_KEY);
        await this.redis.del(this.LOCK_KEY);
        const lockCounter = { dbHits: 0 };
        const lockStart = performance.now();

        await Promise.all(
            Array.from({ length: safeConcurrency }, () =>
                this.getStatsWithLock(lockCounter),
            ),
        );
        const lockMs = Number((performance.now() - lockStart).toFixed(2));

        return {
            concurrentRequests: safeConcurrency,
            withoutLock: {
                postgresQueriesExecuted: noLockCounter.dbHits,
                totalDurationMs: noLockMs,
            },
            withRedisLock: {
                postgresQueriesExecuted: lockCounter.dbHits,
                totalDurationMs: lockMs,
            },
            dbLoadReduction: `${Math.round(((noLockCounter.dbHits - lockCounter.dbHits) / noLockCounter.dbHits) * 100)}% fewer Postgres queries`,
        };
    }
}
