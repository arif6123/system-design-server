import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { RedisModule } from './redis/redis.module.js';
import { PostsModule } from './posts/posts.module.js';
import { CacheLabModule } from './cache-lab/cache-lab.module.js';
import { RateLimitLabModule } from './rate-limit-lab/rate-limit-lab.module.js';
import { ConcurrencyLabModule } from './concurrency-lab/concurrency-lab.module.js';
import { QueueLabModule } from './queue-lab/queue-lab.module.js';
import { FlashSaleModule } from './flash-sale/flash-sale.module.js';

@Module({
  imports: [PrismaModule, RedisModule, PostsModule, CacheLabModule, RateLimitLabModule, ConcurrencyLabModule, QueueLabModule, FlashSaleModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
