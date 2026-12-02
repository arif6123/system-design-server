import { Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { QueueLabService } from './queue-lab.service.js';

@ApiTags('Lab 5: Async Queues')
@Controller('queue-lab')
export class QueueLabController {
  constructor(private readonly queueLabService: QueueLabService) {}

  @Post('sync-email')
  @ApiOperation({ summary: 'Slow SYNC way (user waits 2000ms)' })
  @ApiQuery({ name: 'email', required: false, example: 'alice@example.com' })
  sendSync(@Query('email') email = 'alice@example.com') {
    return this.queueLabService.sendSync(email);
  }

  @Post('async-email')
  @HttpCode(HttpStatus.ACCEPTED) // HTTP 202 Accepted
  @ApiOperation({ summary: 'Fast ASYNC Queue (set failTimes=2 to watch 1s -> 2s auto-retries!)' })
  @ApiQuery({ name: 'email', required: false, example: 'alice@example.com' })
  @ApiQuery({
    name: 'failTimes',
    required: false,
    example: 2,
    description: '0 = succeed immediately, 2 = fail twice then succeed, 3 = fail all 3 (DLQ)',
  })
  sendAsync(
    @Query('email') email = 'alice@example.com',
    @Query('failTimes') failTimes?: string,
  ) {
    return this.queueLabService.sendAsync(email, failTimes ? Number(failTimes) : 0);
  }

  @Get('failed')
  @ApiOperation({ summary: 'Step 3A: Inspect queue counts & Dead-Letter (failed) jobs' })
  getFailedJobs() {
    return this.queueLabService.getFailedJobs();
  }

  @Post('failed/:id/replay')
  @ApiOperation({ summary: 'Step 3B: Replay a Dead-Letter (failed) job after fixing the bug' })
  @ApiParam({ name: 'id', example: '1' })
  replayFailedJob(@Param('id') id: string) {
    return this.queueLabService.replayFailedJob(id);
  }
}