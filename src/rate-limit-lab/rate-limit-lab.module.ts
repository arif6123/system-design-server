import { Module } from '@nestjs/common';
import { RateLimitLabController } from './rate-limit-lab.controller.js';
import { RateLimitLabService } from './rate-limit-lab.service.js';

@Module({
  controllers: [RateLimitLabController],
  providers: [RateLimitLabService],
})
export class RateLimitLabModule {}
