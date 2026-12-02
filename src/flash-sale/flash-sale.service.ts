import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';

@Injectable()
export class FlashSaleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FlashSaleService.name);
  private readonly RATE_LIMIT = 5;
  private readonly RATE_WINDOW_MS = 10_000;
  private readonly CACHE_TTL_SECONDS = 30;

  private emailQueue!: Queue;
  private emailWorker!: Worker;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  // [LAB 5] Start BullMQ Queue + Background Worker for order receipt emails
  onModuleInit() {
    const connection = {
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT) || 6379,
    };

    this.emailQueue = new Queue('flash-sale-receipts', { connection });
    this.emailWorker = new Worker(
      'flash-sale-receipts',
      async (job) => {
        this.logger.log(
          `📧 Sending receipt email for Order #${job.data.orderId} to ${job.data.userId}...`,
        );
        await new Promise((r) => setTimeout(r, 500)); // Simulate SMTP call
        this.logger.log(`✅ Receipt sent for Order #${job.data.orderId}!`);
      },
      { connection },
    );
  }

  async onModuleDestroy() {
    await this.emailWorker?.close();
    await this.emailQueue?.close();
  }

  // =========================================================================
  // [LAB 2] GET PRODUCT WITH REDIS CACHE-ASIDE + 30s TTL
  // =========================================================================
  async getProduct(productId: number) {
    const start = performance.now();
    const cacheKey = `flash-sale:product:${productId}`;

    // 1. Check Redis first
    const cached = await this.redis.get(cacheKey);
    if (cached) {
      return {
        source: 'redis',
        cacheStatus: 'HIT',
        durationMs: Number((performance.now() - start).toFixed(2)),
        product: JSON.parse(cached),
      };
    }

    // 2. Cache MISS -> Read from Postgres & save in Redis for 30s
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });

    if (product) {
      await this.redis.set(
        cacheKey,
        JSON.stringify(product),
        'EX',
        this.CACHE_TTL_SECONDS,
      );
    }

    return {
      source: 'database',
      cacheStatus: 'MISS',
      durationMs: Number((performance.now() - start).toFixed(2)),
      product,
    };
  }

  // =========================================================================
  // [LAB 3] DISTRIBUTED REDIS SLIDING-WINDOW RATE LIMIT (5 req / 10s)
  // =========================================================================
  private async enforceRateLimit(userId: string) {
    const key = `flash-sale:ratelimit:${userId}`;
    const now = Date.now();
    const windowStart = now - this.RATE_WINDOW_MS;

    await this.redis.zremrangebyscore(key, 0, windowStart);
    const count = await this.redis.zcard(key);

    if (count >= this.RATE_LIMIT) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: `Rate limit exceeded (${this.RATE_LIMIT} orders per 10s). Slow down!`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    await this.redis.zadd(
      key,
      now,
      `${now}-${Math.random().toString(36).slice(2, 8)}`,
    );
    await this.redis.pexpire(key, this.RATE_WINDOW_MS);
  }

  // =========================================================================
  // ALL 5 LABS COMBINED: PLACE FLASH-SALE ORDER
  // =========================================================================
  async placeOrder(userId: string, productId: number, idempotencyKey: string) {
    const start = performance.now();

    // Step 1 [LAB 3]: Block bots / spam across all servers using Redis Rate Limit
    await this.enforceRateLimit(userId);

    // Steps 2-4 inside ONE PostgreSQL transaction:
    const result = await this.prisma.$transaction(async (tx) => {
      // Step 2 [LAB 4]: Idempotency Key -> if user retried, return saved receipt!
      const existing = await tx.idempotencyRecord.findUnique({
        where: { key: idempotencyKey },
      });
      if (existing) {
        return {
          replayed: true as const,
          ...(existing.response as Record<string, any>),
        };
      }

      // Step 3 [LAB 4]: Pessimistic Lock (SELECT ... FOR UPDATE) -> zero overselling!
      const rows = await tx.$queryRaw<
        Array<{ id: number; name: string; stock: number }>
      >`
        SELECT id, name, stock FROM products WHERE id = ${productId} FOR UPDATE
      `;
      const product = rows[0];

      if (!product || product.stock <= 0) {
        throw new ConflictException('Sold out! No stock remaining.');
      }

      // Deduct 1 stock safely while locked
      await tx.product.update({
        where: { id: productId },
        data: { stock: product.stock - 1 },
      });

      // Step 4 [LAB 1]: Insert Order into indexed "orders" table (@@index([userId, id]))
      const order = await tx.order.create({
        data: { userId, productId, amount: 100, status: 'CONFIRMED' },
      });

      const receipt = {
        orderId: order.id,
        userId: order.userId,
        productId: order.productId,
        amount: `$${order.amount}`,
        stockLeft: product.stock - 1,
        status: order.status,
      };

      // Save idempotency record inside the same transaction
      await tx.idempotencyRecord.create({
        data: { key: idempotencyKey, response: receipt },
      });

      return { replayed: false as const, ...receipt };
    });

    // If this was a fresh order (not a duplicate retry):
    if (!result.replayed) {
      // Step 5 [LAB 2]: Cache Invalidation -> delete stale product cache in Redis!
      await this.redis.del(`flash-sale:product:${productId}`);

      // Step 6 [LAB 5]: Async Queue -> enqueue receipt email in background (~2ms!)
      await this.emailQueue.add(
        'send-receipt',
        { orderId: result.orderId, userId },
        { attempts: 3, backoff: { type: 'exponential', delay: 1000 } },
      );
    }

    return {
      ...result,
      server: process.env.SERVER_NAME || 'server-1',
      durationMs: Number((performance.now() - start).toFixed(2)),
    };
  }

  // =========================================================================
  // [LAB 1] LIST ORDERS USING COMPOSITE INDEX + CURSOR PAGINATION
  // =========================================================================
  async listOrders(userId: string, cursor = 0, limit = 10) {
    const start = performance.now();
    const orders = await this.prisma.order.findMany({
      where: {
        userId,
        id: { gt: cursor }, // Cursor jump using @@index([userId, id])!
      },
      orderBy: { id: 'asc' },
      take: limit,
    });

    return {
      userId,
      cursor,
      nextCursor: orders.length > 0 ? orders[orders.length - 1].id : null,
      count: orders.length,
      durationMs: Number((performance.now() - start).toFixed(2)),
      orders,
    };
  }
}
