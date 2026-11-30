import { Controller, Headers, Post, Query } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ConcurrencyLabService } from './concurrency-lab.service.js';

// Exposes HTTP routes in Swagger so we can trigger each concurrency experiment with 1 click
@ApiTags('Lab 4: Concurrency, Locking & Idempotency')
@Controller('concurrency-lab')
export class ConcurrencyLabController {
  constructor(private readonly concurrencyService: ConcurrencyLabService) {}

  // Manually resets the iPhone stock in Postgres (default: 5 items)
  @Post('reset')
  @ApiOperation({ summary: 'Reset Flash-Sale iPhone stock (default: 5)' })
  @ApiQuery({ name: 'stock', required: false, example: 5 })
  reset(@Query('stock') stock?: string) {
    return this.concurrencyService.resetProduct(stock ? Number(stock) : 5);
  }

  // Step 1: Sends 20 simultaneous buyers to buy 5 iPhones WITHOUT any lock -> watch stock go negative!
  @Post('test-race-condition')
  @ApiOperation({
    summary: 'Step 1: Fire 20 simultaneous buyers on 5 iPhones (NO LOCK -> Overselling Bug!)',
  })
  @ApiQuery({ name: 'stock', required: false, example: 5 })
  @ApiQuery({ name: 'buyers', required: false, example: 20 })
  testRaceCondition(
    @Query('stock') stock?: string,
    @Query('buyers') buyers?: string,
  ) {
    return this.concurrencyService.testRaceCondition(
      stock ? Number(stock) : 5,
      buyers ? Number(buyers) : 20,
    );
  }

  // Step 2: Same 20 simultaneous buyers on 5 iPhones WITH Pessimistic Lock -> 0 overselling!
  @Post('test-pessimistic-lock')
  @ApiOperation({
    summary: 'Step 2: 20 simultaneous buyers WITH Pessimistic Lock (SELECT FOR UPDATE)',
  })
  @ApiQuery({ name: 'stock', required: false, example: 5 })
  @ApiQuery({ name: 'buyers', required: false, example: 20 })
  testPessimisticLock(
    @Query('stock') stock?: string,
    @Query('buyers') buyers?: string,
  ) {
    return this.concurrencyService.testPessimisticLock(
      stock ? Number(stock) : 5,
      buyers ? Number(buyers) : 20,
    );
  }

  // Step 3: Same 20 simultaneous buyers WITH Optimistic Lock (version column + retry, no DB row lock)
  @Post('test-optimistic-lock')
  @ApiOperation({
    summary: 'Step 3: 20 simultaneous buyers WITH Optimistic Lock (version column + retry)',
  })
  @ApiQuery({ name: 'stock', required: false, example: 5 })
  @ApiQuery({ name: 'buyers', required: false, example: 20 })
  testOptimisticLock(
    @Query('stock') stock?: string,
    @Query('buyers') buyers?: string,
  ) {
    return this.concurrencyService.testOptimisticLock(
      stock ? Number(stock) : 5,
      buyers ? Number(buyers) : 20,
    );
  }

  // Step 4: Safe purchase with Idempotency-Key header (retry 3x -> stock deducted ONLY ONCE!)
  @Post('buy-idempotent')
  @ApiOperation({
    summary: 'Step 4: Safe purchase with Idempotency-Key header (retry 3x -> charges ONCE!)',
  })
  @ApiHeader({ name: 'idempotency-key', required: true, example: 'order-abc-123' })
  buyIdempotent(@Headers('idempotency-key') key: string) {
    return this.concurrencyService.buyWithIdempotency(key || 'default-key');
  }
}
