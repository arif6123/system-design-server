import { Module } from '@nestjs/common';
import { QueueLabController } from './queue-lab.controller.js';
import { QueueLabService } from './queue-lab.service.js';

@Module({
  controllers: [QueueLabController],
  providers: [QueueLabService],
})
export class QueueLabModule {}