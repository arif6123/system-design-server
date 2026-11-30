import { Module } from '@nestjs/common';
import { ConcurrencyLabController } from './concurrency-lab.controller.js';
import { ConcurrencyLabService } from './concurrency-lab.service.js';

@Module({
  controllers: [ConcurrencyLabController],
  providers: [ConcurrencyLabService],
})
export class ConcurrencyLabModule {}
