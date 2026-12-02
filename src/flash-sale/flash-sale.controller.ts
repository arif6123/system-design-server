import { Controller, Get, Headers, Param, Post, Query } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { FlashSaleService } from './flash-sale.service.js';

@ApiTags('Lab 6 (Capstone): Flash-Sale Order API')
@Controller('flash-sale')
export class FlashSaleController {
  constructor(private readonly flashSaleService: FlashSaleService) {}

  @Get('products/:id')
  @ApiOperation({ summary: '[Lab 2] Get product via Redis Cache-Aside + 30s TTL' })
  @ApiParam({ name: 'id', example: 1 })
  getProduct(@Param('id') id: string) {
    return this.flashSaleService.getProduct(Number(id));
  }

  @Post('orders')
  @ApiOperation({
    summary:
      '[Labs 1-5] Place order (Rate Limit -> Idempotency -> Pessimistic Lock -> Invalidate Cache -> BullMQ Email)',
  })
  @ApiQuery({ name: 'userId', required: false, example: 'alice' })
  @ApiQuery({ name: 'productId', required: false, example: 1 })
  @ApiHeader({ name: 'idempotency-key', required: true, example: 'fs-order-001' })
  placeOrder(
    @Query('userId') userId = 'alice',
    @Query('productId') productId = '1',
    @Headers('idempotency-key') idempotencyKey: string,
  ) {
    return this.flashSaleService.placeOrder(
      userId,
      Number(productId),
      idempotencyKey || `auto-${Date.now()}`,
    );
  }

  @Get('orders')
  @ApiOperation({
    summary: '[Lab 1] List user orders with Composite Index + Cursor Pagination',
  })
  @ApiQuery({ name: 'userId', required: false, example: 'alice' })
  @ApiQuery({ name: 'cursor', required: false, example: 0 })
  @ApiQuery({ name: 'limit', required: false, example: 10 })
  listOrders(
    @Query('userId') userId = 'alice',
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.flashSaleService.listOrders(
      userId,
      cursor ? Number(cursor) : 0,
      limit ? Number(limit) : 10,
    );
  }
}
