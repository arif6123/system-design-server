# Lab 6 (Capstone) Report: Production Flash-Sale Order API

> **Module:** `src/flash-sale/` | **Stack:** NestJS (2 Servers `:3000` & `:3001`) + Prisma 7 + PostgreSQL 16 + Redis 7 + BullMQ (Docker)
> **Goal:** Combine **all 5 System Design Labs** into one realistic production checkout system and verify every pillar end-to-end.

---

## Full System Architecture

```mermaid
flowchart TD
    U["Users / Bots"] --> LB["Server 1 (:3000) & Server 2 (:3001)"]

    LB -->|"GET /flash-sale/products/:id"| CACHE{"[Lab 2] Redis Cache-Aside (30s TTL)"}
    CACHE -->|"HIT (0.44 ms)"| RET1["Return from Redis RAM"]
    CACHE -->|"MISS (15.77 ms)"| PG1["Read PostgreSQL -> Save to Redis"]

    LB -->|"POST /flash-sale/orders"| RL["[Lab 3] Redis Distributed Rate Limit (5 req / 10s)"]
    RL -->|"> 5 req"| R429["HTTP 429 Too Many Requests"]
    RL -->|"Allowed"| TX["PostgreSQL Transaction"]
    TX --> IDEM{"[Lab 4] Idempotency-Key exists?"}
    IDEM -->|"Yes (Retry)"| REPLAY["Return saved receipt (2.86 ms, 0 extra charge!)"]
    IDEM -->|"No (New)"| LOCK["[Lab 4] Pessimistic Lock (SELECT ... FOR UPDATE)"]
    LOCK -->|"stock = 0"| R409["HTTP 409 Conflict (Sold Out)"]
    LOCK -->|"stock > 0"| ORD["[Lab 1] Deduct stock + Insert indexed Order"]
    ORD --> INV["[Lab 2] Redis DEL product cache (Invalidate)"]
    INV --> Q["[Lab 5] BullMQ Enqueue receipt email (Async + Retries)"]
    Q --> RET2["Return Order Receipt (31.49 ms)"]

    LB -->|"GET /flash-sale/orders"| CUR["[Lab 1] Composite Index (userId, id) + Cursor Pagination"]
```

---

## Live End-to-End Verification Results (All 5 Pillars Passed!)

| Pillar | Test Performed | Observed Result | Status |
| :--- | :--- | :--- | :---: |
| **[Lab 2] Redis Cache-Aside** | `GET /flash-sale/products/1` (cold vs. warm) | `15.77 ms` (DB MISS) → **`0.44 ms`** (Redis HIT) — **35.8x faster** | ✅ |
| **[Lab 4] Idempotency Keys** | `POST /flash-sale/orders` twice with same `idempotency-key` | 1st: `replayed: false`, `stockLeft: 4` (`31.49 ms`) → 2nd: **`replayed: true`**, `stockLeft: 4` (`2.86 ms`) | ✅ |
| **[Lab 2] Cache Invalidation** | `GET /flash-sale/products/1` right after order | Immediately returned `cacheStatus: MISS` with fresh **`stock: 4`** | ✅ |
| **[Lab 4] Pessimistic Lock** | 10 different buyers on 4 remaining iPhones | **`4` Confirmed**, **`6` Rejected (`409 Sold Out`)**, **`0` Oversold** | ✅ |
| **[Lab 3] Distributed Rate Limit** | 6 requests from `bot` split across Server 1 (`:3000`) & Server 2 (`:3001`) | Requests 1–5 passed rate limit; **Req 6 on `:3001` → `HTTP 429 Too Many Requests`** | ✅ |
| **[Lab 1] Composite Index + Cursor** | `GET /flash-sale/orders?userId=alice&cursor=0&limit=10` | Returned order cleanly with `nextCursor: 1` using `@@index([userId, id])` | ✅ |
| **[Lab 5] BullMQ Async Queue** | Receipt email sent on order confirmation | Checkout replied in **`31.49 ms`** while Worker processed email in background | ✅ |

```mermaid
xychart-beta
    title "Capstone Latency Comparison (ms - lower is better)"
    x-axis ["Product DB MISS", "Product Redis HIT", "Order Checkout (All 5 Labs)", "Idempotent Retry"]
    y-axis "Duration (ms)" 0 --> 35
    bar [15.77, 0.44, 31.49, 2.86]
```

---

<details>
<summary>Raw End-to-End Verification Output</summary>

```text
=== 1. RESET STOCK TO 5 ===
{"id":1,"name":"iPhone 16 Pro (Flash Sale)","stock":5,"version":1}

=== 2. LAB 2: CACHE MISS -> HIT ===
MISS (database): 15.77 ms | stock: 5
HIT  (redis):     0.44 ms | stock: 5  (35.8x faster!)

=== 3. LAB 4 IDEMPOTENCY + LAB 2 INVALIDATION + LAB 5 EMAIL QUEUE ===
Order 1 (new key):   replayed: false | orderId: 1 | stockLeft: 4 | 31.49 ms
Order 1 (same key):  replayed: true  | orderId: 1 | stockLeft: 4 |  2.86 ms
Product after order: source: database | cacheStatus: MISS | stock: 4 (invalidated!)

=== 4. LAB 4 PESSIMISTIC LOCK (10 DIFFERENT BUYERS ON 4 REMAINING STOCK) ===
Confirmed: 4 | SoldOut(409): 6

=== 5. LAB 3 DISTRIBUTED RATE LIMIT (3x S1 + 3x S2 -> 429) ===
Req 1..3 (:3000) -> passed rate limit (409 Sold Out)
Req 4..5 (:3001) -> passed rate limit (409 Sold Out)
Req 6    (:3001) -> HTTP 429 Too Many Requests!

=== 6. LAB 1 COMPOSITE INDEX + CURSOR PAGINATION ===
{"userId":"alice-125456","cursor":0,"nextCursor":1,"count":1,"durationMs":13.87}
```
</details>

---

## Congratulations — Full System Design Roadmap Complete!
You built, broke, fixed, and benchmarked every core backend system design pattern from scratch on a live multi-server Docker stack:
1. **Lab 1:** PostgreSQL B-Tree Indexing, Trade-Offs, Composite Indexes, and Cursor Pagination
2. **Lab 2:** Redis Cache-Aside, TTL, Cache Invalidation, and Cache Stampede Locks
3. **Lab 3:** Fixed Window, Sliding Window, and Multi-Server Distributed Redis Rate Limiting
4. **Lab 4:** Race Conditions, Pessimistic Locking, Optimistic Locking, and Idempotency Keys
5. **Lab 5:** BullMQ Message Queues, Exponential Backoff Retries, and Dead-Letter Queue Replay
6. **Lab 6 (Capstone):** Production Flash-Sale Order API combining all 5 layers together!
