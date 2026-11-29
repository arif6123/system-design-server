import { Module } from '@nestjs/common';
import { CacheLabController } from './cache-lab.controller.js';
import { CacheLabService } from './cache-lab.service.js';

@Module({
  controllers: [CacheLabController],
  providers: [CacheLabService],
})
export class CacheLabModule {}