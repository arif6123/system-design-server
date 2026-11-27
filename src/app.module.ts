import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { RedisModule } from './redis/redis.module.js';
import { PostsModule } from './posts/posts.module.js';

@Module({
  imports: [PrismaModule, RedisModule, PostsModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
