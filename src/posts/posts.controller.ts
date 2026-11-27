import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { PostsService } from './posts.service.js';
import { CreatePostDto } from './dto/create-post.dto.js';

@ApiTags('Posts')
@Controller('posts')
export class PostsController {
  constructor(private readonly postsService: PostsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a single post' })
  create(@Body() dto: CreatePostDto) {
    return this.postsService.create(dto);
  }

  @Post('seed')
  @ApiOperation({ summary: 'Bulk-create posts (default: 100,000 rows)' })
  @ApiQuery({ name: 'count', required: false, example: 100000 })
  seed(@Query('count') count?: string) {
    const total = count ? Number(count) : 100_000;
    return this.postsService.seedMany(total);
  }

  @Get('search')
  @ApiOperation({ summary: 'Search a post by slug + see EXPLAIN ANALYZE' })
  @ApiQuery({ name: 'slug', required: true, example: 'post-85000' })
  findBySlug(@Query('slug') slug: string) {
    return this.postsService.findBySlug(slug);
  }

  @Get('index-tradeoffs')
  @ApiOperation({ summary: 'Show index disk cost + cases where indexes are NOT used' })
  getIndexTradeoffs() {
    return this.postsService.getIndexTradeoffs();
  }

  @Get('composite-test')
  @ApiOperation({ summary: 'Test Composite Index & Left-Most Prefix Rule' })
  testCompositeIndex() {
    return this.postsService.testCompositeIndex();
  }

  @Get('compare-pagination')
  @ApiOperation({ summary: 'Compare OFFSET vs Cursor pagination at deep rows' })
  @ApiQuery({ name: 'offset', required: false, example: 90000 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  comparePagination(
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
  ) {
    return this.postsService.comparePagination(
      offset ? Number(offset) : 90_000,
      limit ? Number(limit) : 20,
    );
  }

  @Get()
  @ApiOperation({ summary: 'List posts with OFFSET pagination' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  findAll(@Query('page') page?: string, @Query('limit') limit?: string) {
    return this.postsService.findAll(
      page ? Number(page) : 1,
      limit ? Number(limit) : 20,
    );
  }
}
