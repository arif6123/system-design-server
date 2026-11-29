import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Query,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { RateLimitLabService } from './rate-limit-lab.service.js';

@ApiTags('Lab 3: Rate Limiting')
@Controller('rate-limit-lab')
export class RateLimitLabController {
  constructor(private readonly rateLimitService: RateLimitLabService) {}

  @Get('fixed-window')
  @ApiOperation({
    summary: 'Step 1: Fixed Window Rate Limiter (5 requests / 10 seconds, in-memory)',
  })
  @ApiQuery({ name: 'userId', required: false, example: 'alice' })
  testFixedWindow(
    @Query('userId') userId = 'guest',
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = this.rateLimitService.checkFixedWindow(userId);

    // Tell the caller their quota via standard HTTP headers
    res.setHeader('X-RateLimit-Limit', result.limit);
    res.setHeader('X-RateLimit-Remaining', result.remaining);
    res.setHeader('X-RateLimit-Reset', `${result.resetInSeconds}s`);

    // If over the limit -> politely block with HTTP 429 Too Many Requests
    if (!result.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: `Rate limit exceeded! Try again in ${result.resetInSeconds}s.`,
          userId,
          ...result,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return {
      message: 'Request allowed',
      algorithm: 'Fixed Window (In-Memory)',
      userId,
      ...result,
    };
  }

  @Get('sliding-window')
  @ApiOperation({
    summary: 'Step 2: Sliding Window Rate Limiter (5 requests / rolling 10s, no boundary loophole)',
  })
  @ApiQuery({ name: 'userId', required: false, example: 'alice' })
  testSlidingWindow(
    @Query('userId') userId = 'guest',
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = this.rateLimitService.checkSlidingWindow(userId);

    res.setHeader('X-RateLimit-Limit', result.limit);
    res.setHeader('X-RateLimit-Remaining', result.remaining);
    res.setHeader('X-RateLimit-Reset', `${result.resetInSeconds}s`);

    if (!result.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: `Sliding window limit exceeded! Next slot opens in ${result.resetInSeconds}s.`,
          userId,
          ...result,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return {
      message: 'Request allowed',
      algorithm: 'Sliding Window Log (In-Memory)',
      userId,
      ...result,
    };
  }

  // Test across 2 doors:
  // - Door 1 (Server 1): http://localhost:3000/rate-limit-lab/redis-sliding-window?userId=bob
  // - Door 2 (Server 2): http://localhost:3001/rate-limit-lab/redis-sliding-window?userId=bob
  // Both doors read & write the exact same Redis clipboard, so switching doors cannot cheat!
  @Get('redis-sliding-window')
  @ApiOperation({
    summary: 'Step 3: Distributed Sliding Window using Redis Sorted Set (shared across all servers)',
  })
  @ApiQuery({ name: 'userId', required: false, example: 'bob' })
  async testRedisSlidingWindow(
    @Query('userId') userId = 'guest',
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.rateLimitService.checkRedisSlidingWindow(userId);

    res.setHeader('X-RateLimit-Limit', result.limit);
    res.setHeader('X-RateLimit-Remaining', result.remaining);
    res.setHeader('X-RateLimit-Reset', `${result.resetInSeconds}s`);

    if (!result.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: `Distributed rate limit exceeded! Next slot opens in ${result.resetInSeconds}s.`,
          userId,
          ...result,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return {
      message: 'Request allowed',
      algorithm: 'Distributed Sliding Window (Redis ZSET)',
      userId,
      ...result,
    };
  }
}
