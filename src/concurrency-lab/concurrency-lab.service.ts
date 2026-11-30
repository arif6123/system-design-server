import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

// This service simulates a Flash Sale shop with 1 hot product (Product #1: iPhone 16 Pro)
@Injectable()
export class ConcurrencyLabService {
  private readonly PRODUCT_ID = 1; // The single flash-sale product we test on

  // Inject PrismaService so we can read & update the "products" table in PostgreSQL
  constructor(private readonly prisma: PrismaService) {}

  // Helper: pauses for a tiny number of milliseconds (e.g. 15ms)
  // Used to simulate real-world work like checking a payment card or network delay
  private sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Helper: Resets Product #1 back to a clean starting state before each test
  // "upsert" means: if Product #1 already exists -> update it back to stock = 5;
  //                 if Product #1 does not exist yet -> create it with stock = 5.
  async resetProduct(stock = 5) {
    return this.prisma.product.upsert({
      where: { id: this.PRODUCT_ID },
      update: { stock, version: 1, name: 'iPhone 16 Pro (Flash Sale)' },
      create: {
        id: this.PRODUCT_ID,
        name: 'iPhone 16 Pro (Flash Sale)',
        stock,
        version: 1,
      },
    });
  }

  // =========================================================================
  // STEP 1: UNSAFE BUY (NO LOCK -> RACE CONDITION / NEGATIVE STOCK!)
  // =========================================================================
  // Imagine 20 buyers walk into the store at the EXACT same second when only 5 iPhones exist:
  //   1. Each buyer checks the shelf (reads stock from Postgres).
  //      Because all 20 look at the exact same moment, ALL 20 see "5 iPhones available!"
  //   2. Each buyer takes 15ms to swipe their card (await this.sleep(15)).
  //   3. Each buyer tells Postgres: "subtract 1 from stock" -> ALL 20 orders succeed!
  //   4. Result: 5 - 20 = -15 iPhones in stock! We oversold 15 phones we don't have!
  private async buyUnsafe(): Promise<boolean> {
    // Step 1: Look at the shelf (read current stock from PostgreSQL)
    const product = await this.prisma.product.findUnique({
      where: { id: this.PRODUCT_ID },
    });

    // If shelf is empty (0 or less), tell the buyer "Sold Out!"
    if (!product || product.stock <= 0) {
      return false;
    }

    // Step 2: Tiny 15ms pause (simulates payment check / real-world delay)
    // DANGER: While Buyer #1 is paused here, Buyers #2..#20 ALSO pass Step 1 above!
    await this.sleep(15);

    // Step 3: Subtract 1 from stock in PostgreSQL (without checking again or locking!)
    await this.prisma.product.update({
      where: { id: this.PRODUCT_ID },
      data: { stock: { decrement: 1 } },
    });

    return true; // Tell this buyer: "Order Confirmed!"
  }

  // Runs the flash-sale simulation:
  // Puts 5 iPhones on the shelf, then sends 20 buyers at the EXACT same millisecond!
  async testRaceCondition(initialStock = 5, buyers = 20) {
    // 1. Put 5 fresh iPhones on the shelf
    await this.resetProduct(initialStock);

    // 2. Promise.all(...) fires ALL 20 buyUnsafe() calls at the EXACT same time (in parallel)
    const results = await Promise.all(
      Array.from({ length: buyers }, () => this.buyUnsafe()),
    );

    // 3. Count how many buyers got "Order Confirmed" (true) vs "Sold Out" (false)
    const ordersConfirmed = results.filter((ok) => ok).length;
    const rejectedAsSoldOut = results.filter((ok) => !ok).length;

    // 4. Check what number is actually left in PostgreSQL after the chaos
    const finalProduct = await this.prisma.product.findUnique({
      where: { id: this.PRODUCT_ID },
    });

    return {
      mode: 'UNSAFE (No Locking)',
      initialStock,
      concurrentBuyers: buyers,
      ordersConfirmed,                     // BUG: Should be max 5, but hits 20!
      rejectedAsSoldOut,                   // BUG: Should be 15, but is 0!
      finalStockInDb: finalProduct?.stock, // BUG: Drops to -15 (negative stock!)
      oversoldCount: Math.max(ordersConfirmed - initialStock, 0),
    };
  }

  // =========================================================================
  // STEP 2: PESSIMISTIC LOCKING ("Lock the bathroom door" -> ZERO overselling!)
  // =========================================================================
  // Same 20 buyers, same 15ms pause — ONLY difference is SELECT ... FOR UPDATE!
  private async buyPessimistic(): Promise<boolean> {
    // 1. OPEN PROTECTED ROOM (DB Transaction):
    //    Any lock we grab inside here stays locked until this whole block finishes.
    return this.prisma.$transaction(async (tx) => {
      // 2. WHERE THE LOCK HAPPENS + WHERE OTHER BUYERS ARE HELD IN LINE:
      //    - Buyer #1 reaches "FOR UPDATE" -> Postgres LOCKS row #1 in "products".
      //    - Buyers #2..#20 reach this EXACT line -> Postgres HOLDS/PAUSES them here
      //      in a queue until Buyer #1 exits the $transaction block below!
      const rows = await tx.$queryRaw<Array<{ id: number; stock: number }>>`
        SELECT id, stock FROM products WHERE id = ${this.PRODUCT_ID} FOR UPDATE
      `;
      const product = rows[0];

      // 3. MAIN CONDITION (Safe now because ONLY 1 buyer can check this at a time!):
      //    Buyers #1..#5 see stock = 5, 4, 3, 2, 1 -> pass!
      //    Buyers #6..#20 see stock = 0 -> return false ("Sold Out!") and release lock.
      if (!product || product.stock <= 0) {
        return false;
      }

      // 4. PAYMENT PAUSE (15ms):
      //    Even while paused here, Buyers #2..#20 are STILL held at Step 2 above!
      await this.sleep(15);

      // 5. UPDATE STOCK:
      //    Safely save stock - 1 (5 -> 4 -> 3 -> 2 -> 1 -> 0).
      await tx.product.update({
        where: { id: this.PRODUCT_ID },
        data: { stock: product.stock - 1 },
      });

      // 6. WHERE THE LOCK IS RELEASED:
      //    Returning from $transaction runs COMMIT -> Postgres UNLOCKS row #1
      //    so the next buyer waiting at Step 2 can immediately enter!
      return true;
    });
  }

  // Fires 20 simultaneous buyers on 5 iPhones WITH Pessimistic Locking
  async testPessimisticLock(initialStock = 5, buyers = 20) {
    await this.resetProduct(initialStock);
    const start = performance.now();

    // All 20 buyers arrive at the exact same millisecond, just like Step 1
    const results = await Promise.all(
      Array.from({ length: buyers }, () => this.buyPessimistic()),
    );

    const ordersConfirmed = results.filter((ok) => ok).length;
    const rejectedAsSoldOut = results.filter((ok) => !ok).length;
    const finalProduct = await this.prisma.product.findUnique({
      where: { id: this.PRODUCT_ID },
    });

    return {
      mode: 'PESSIMISTIC LOCK (SELECT ... FOR UPDATE)',
      initialStock,
      concurrentBuyers: buyers,
      ordersConfirmed,                     // FIXED: Exactly 5!
      rejectedAsSoldOut,                   // FIXED: Exactly 15!
      finalStockInDb: finalProduct?.stock, // FIXED: Exactly 0 (never negative!)
      oversoldCount: Math.max(ordersConfirmed - initialStock, 0),
      durationMs: Number((performance.now() - start).toFixed(2)),
    };
  }

  // =========================================================================
  // STEP 3: OPTIMISTIC LOCKING ("No door lock — check version before saving!")
  // =========================================================================
  // Instead of locking the row in Postgres, every product has a "version" number (starts at 1).
  // Buyers read freely with NO lock, then try to save ONLY IF "version" hasn't changed.
  // If another buyer beat them to it, their update affects 0 rows -> they retry!
  private async buyOptimistic(): Promise<{ ok: boolean; retries: number }> {
    const maxRetries = 15; // Max times a buyer will retry after a conflict
    let retries = 0;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      // 1. READ FREELY (NO LOCK — all 20 buyers can read at the same time!)
      const product = await this.prisma.product.findUnique({
        where: { id: this.PRODUCT_ID },
      });

      // 2. MAIN STOCK CONDITION:
      //    If shelf is empty -> stop immediately and say "Sold Out!"
      if (!product || product.stock <= 0) {
        return { ok: false, retries };
      }

      // 3. ATOMIC VERSION CHECK + UPDATE (The heart of Optimistic Locking!):
      //    Tells Postgres: "Update stock = stock - 1 AND bump version = version + 1
      //    ONLY IF version is STILL the exact number I just read!"
      //    - If 20 buyers all try WHERE version = 1 at once, ONLY 1 buyer wins (count = 1).
      //    - The other 19 buyers get count = 0 because version is already 2!
      const updated = await this.prisma.product.updateMany({
        where: {
          id: this.PRODUCT_ID,
          version: product.version,
        },
        data: {
          stock: product.stock - 1,
          version: product.version + 1,
        },
      });

      // 4. DID THIS BUYER WIN?
      if (updated.count === 1) {
        return { ok: true, retries }; // Order Confirmed! (Zero DB row lock used!)
      }

      // 5. CONFLICT DETECTED (updated.count === 0):
      //    Another buyer changed version first -> wait 5ms and loop again with fresh data!
      retries += 1;
      await this.sleep(5);
    }

    return { ok: false, retries }; // Too many conflicts -> gave up
  }

  // Fires 20 simultaneous buyers on 5 iPhones WITH Optimistic Locking
  async testOptimisticLock(initialStock = 5, buyers = 20) {
    await this.resetProduct(initialStock);
    const start = performance.now();

    const results = await Promise.all(
      Array.from({ length: buyers }, () => this.buyOptimistic()),
    );

    const ordersConfirmed = results.filter((r) => r.ok).length;
    const totalConflictRetries = results.reduce((sum, r) => sum + r.retries, 0);
    const finalProduct = await this.prisma.product.findUnique({
      where: { id: this.PRODUCT_ID },
    });

    return {
      mode: 'OPTIMISTIC LOCK (version column + retry)',
      initialStock,
      concurrentBuyers: buyers,
      ordersConfirmed,                     // FIXED: Exactly 5!
      rejectedAsSoldOut: buyers - ordersConfirmed, // FIXED: Exactly 15!
      totalConflictRetries,                // Shows how many times buyers collided & retried!
      finalStockInDb: finalProduct?.stock, // FIXED: Exactly 0!
      finalVersionInDb: finalProduct?.version, // Bumped 1 -> 6 (5 successful purchases!)
      oversoldCount: Math.max(ordersConfirmed - initialStock, 0),
      durationMs: Number((performance.now() - start).toFixed(2)),
    };
  }

  // =========================================================================
  // STEP 4: IDEMPOTENCY KEY ("Same user retries POST 3 times -> charge ONCE!")
  // =========================================================================
  // Protects against double-clicks or flaky Wi-Fi retries (like Stripe / bKash):
  // - Frontend sends a unique "Idempotency-Key" header (e.g. "order-abc-123").
  // - 1st call: deducts 1 stock, saves receipt in "idempotency_records" table.
  // - 2nd & 3rd calls (same key): finds saved receipt -> skips deduction & returns SAME receipt!
  async buyWithIdempotency(idempotencyKey: string) {
    return this.prisma.$transaction(async (tx) => {
      // 1. CHECK IF THIS EXACT REQUEST ALREADY RAN BEFORE:
      const existing = await tx.idempotencyRecord.findUnique({
        where: { key: idempotencyKey },
      });

      // 2. DUPLICATE RETRY DETECTED -> DO NOT CHARGE / DEDUCT STOCK AGAIN!
      if (existing) {
        return {
          replayedFromIdempotencyStore: true,
          note: 'Duplicate retry detected! Stock was NOT deducted a second time.',
          ...(existing.response as Record<string, any>),
        };
      }

      // 3. FIRST TIME SEEING THIS KEY -> Lock product row & safely deduct 1 stock
      const rows = await tx.$queryRaw<Array<{ id: number; stock: number }>>`
        SELECT id, stock FROM products WHERE id = ${this.PRODUCT_ID} FOR UPDATE
      `;
      const product = rows[0];

      if (!product || product.stock <= 0) {
        return {
          replayedFromIdempotencyStore: false,
          status: 'SOLD_OUT',
          stockLeft: 0,
          tip: 'Call POST /concurrency-lab/reset first to refill stock to 5!',
        };
      }

      const updated = await tx.product.update({
        where: { id: this.PRODUCT_ID },
        data: { stock: product.stock - 1 },
      });

      const receipt = {
        idempotencyKey,
        status: 'ORDER_CONFIRMED',
        chargedAmount: '$100',
        stockLeftAfterOrder: updated.stock,
        processedAt: new Date().toISOString(),
      };

      // 4. SAVE RECEIPT UNDER THIS KEY so any future retry returns it safely
      await tx.idempotencyRecord.create({
        data: { key: idempotencyKey, response: receipt },
      });

      return {
        replayedFromIdempotencyStore: false,
        note: 'First request processed! Stock deducted ONCE.',
        ...receipt,
      };
    });
  }
}
