import { Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CacheLabService } from './cache-lab.service.js';

@ApiTags('Lab 2: Redis Caching')
@Controller('cache-lab')
export class CacheLabController {
  constructor(private readonly cacheLabService: CacheLabService) {}

  @Get('stats')
  @ApiOperation({ summary: 'Experiment 1: Cache-Aside + 30s TTL (Category Stats on 100k posts)' })
  getCategoryStats() {
    return this.cacheLabService.getCategoryStats();
  }

  @Patch('posts/:id/views')
  @ApiOperation({ summary: 'Experiment 2: Update post views with/without Cache Invalidation' })
  @ApiParam({ name: 'id', example: 1 })
  @ApiQuery({ name: 'views', required: true, example: 1000000 })
  @ApiQuery({ name: 'invalidate', required: false, example: false })
  updatePostViews(
    @Param('id') id: string,
    @Query('views') views: string,
    @Query('invalidate') invalidate?: string,
  ) {
    const shouldInvalidate = invalidate !== 'false';
    return this.cacheLabService.updatePostViews(
      Number(id),
      Number(views),
      shouldInvalidate,
    );
  }

  @Get('stampede-test')
  @ApiOperation({
    summary: 'Experiment 3: Cache Stampede — 20 concurrent requests WITHOUT vs WITH Redis lock',
  })
  @ApiQuery({ name: 'concurrency', required: false, example: 20 })
  testCacheStampede(@Query('concurrency') concurrency?: string) {
    return this.cacheLabService.testCacheStampede(
      concurrency ? Number(concurrency) : 20,
    );
  }
}