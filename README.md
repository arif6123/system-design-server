# System Design Server — Completed Setup Log

A step-by-step record of everything completed so far in this project.

---

## 1. Cleaned Up Prisma 7 Structure
- Changed Prisma generator output from `../generated/prisma` to `./generated` in `prisma/schema.prisma` (so all Prisma files stay inside `prisma/`).
- Added `moduleFormat = "cjs"` and `importFileExtension = "js"` to `prisma/schema.prisma` so the Prisma 7 client works cleanly with NestJS (CommonJS) locally and inside Docker.
- Updated `src/prisma/prisma.service.ts` to import `PrismaClient` from `../../prisma/generated/client.js`.
- Updated `.gitignore` (`/prisma/generated`) and `eslint.config.mjs` to ignore auto-generated Prisma files.
- Removed the old root `generated/` folder.

## 2. Set Up Docker (NestJS + PostgreSQL)
- Created `.dockerignore` to keep `node_modules`, `dist`, `prisma/generated`, and `.env` out of the Docker build context.
- Created `Dockerfile` using `node:22-alpine`:
  - Installs dependencies (`npm ci`)
  - Copies `prisma/` and `prisma7.config.ts` and runs `npm run prisma:generate`
  - Copies source code and runs `npm run build`
  - Starts the compiled app (`node dist/src/main.js`)
- Created `docker-compose.yml` with:
  - **`db`** (`postgres:16-alpine`): mapped to host port `5435 -> 5432` (to avoid local port conflicts), persistent volume `postgres_data`, and `pg_isready` healthcheck.
  - **`app`** (NestJS): mapped to port `3000`, waits for healthy services, connects internally via `db:5432`, and mounts `./src:/app/src` with `command: npm run start:dev` for live hot-reload.
- Updated `.env` with `DATABASE_URL="postgresql://postgres:postgres@localhost:5435/system_design?schema=public"` for running Prisma CLI commands from the host machine.

## 3. Set Up Redis (Docker + NestJS)
- Installed `ioredis` (`npm install ioredis`).
- Added **`redis`** (`redis:7-alpine`) to `docker-compose.yml` with port `6379:6379`, persistent volume `redis_data`, and `redis-cli ping` healthcheck.
- Passed `REDIS_HOST=redis` and `REDIS_PORT=6379` to the `app` container (and added `REDIS_HOST=localhost`, `REDIS_PORT=6379` to `.env`).
- Created `src/redis/redis.service.ts` (extends `Redis`, pings on startup, quits on shutdown).
- Created `@Global()` `src/redis/redis.module.ts` and registered `RedisModule` in `src/app.module.ts`.

## 4. Created Learning Roadmap Tracker
- Created `roadmap.html` with interactive checkboxes and `localStorage` progress tracking.

## 5. Verified Live Stack in Docker
- Ran `docker compose up --build -d` and verified in `docker compose logs -f app`:
  - NestJS watch mode compiled with `0 errors`
  - `PrismaService`: Database connected successfully via Prisma
  - `RedisService`: Redis connected successfully (`PONG`)
  - Server live at `http://localhost:3000`
  - Swagger docs live at `http://localhost:3000/api`

## 6. Completed Lab 1 — Database Indexing & Pagination
- Built `src/posts/` module (`POST /posts`, `POST /posts/seed`, `GET /posts/search`, `GET /posts`, `GET /posts/index-tradeoffs`, `GET /posts/composite-test`, `GET /posts/compare-pagination`) using `npx prisma migrate dev`.
- Seeded **100,000 rows** in batches (`createMany`) and benchmarked all 4 concepts in PostgreSQL:
  - **B-Tree Index (`slug`):** `5.115 ms` (`Seq Scan`) → `0.035 ms` (`Index Scan`) — **146x faster**
  - **Index Trade-Offs:** 2 indexes added `5,312 kB` (+58% disk overhead); verified low-cardinality `Seq Scan` and leading `%` wildcard breaking B-Tree
  - **Composite Index (`[category, views]`):** `3.816 ms` (with left column) vs. `17.611 ms` (skipping left column) — **4.6x faster**
  - **Offset vs. Cursor Pagination (depth 90,000):** `10.990 ms` (`90,020` rows scanned) → `0.084 ms` (`20` rows scanned) — **131x faster**
- Documented full results & visualizations in [docs/database_indexing_pagination_report.md](docs/database_indexing_pagination_report.md).

## 7. Completed Lab 2 — Redis Caching Patterns
- Built `src/cache-lab/` module (`GET /cache-lab/stats`, `PATCH /cache-lab/posts/:id/views`, `GET /cache-lab/stampede-test`) using `RedisService` (`ioredis`).
- Benchmarked all 3 caching patterns on 100,000 PostgreSQL rows:
  - **Cache-Aside + TTL (30s):** `138.73 ms` (cold DB) / `32.50 ms` (warm DB) → **`2.02 ms`** (Redis HIT) — **16x–68x faster**
  - **Cache Invalidation:** Verified immediate cache eviction via `redis.del()` on DB update (`cacheKeyDeleted: true`)
  - **Cache Stampede Protection (`SET NX PX` lock, 100 concurrent misses):** `100` Postgres queries (`406.54 ms`) → **`1` Postgres query (`71.25 ms`)** — **99% fewer DB queries, 5.7x faster**
- Documented full results & visualizations in [docs/redis.md](docs/redis.md).

## 8. Completed Lab 3 — Rate Limiting (In-Memory → Distributed Redis)
- Built `src/rate-limit-lab/` module (`GET /rate-limit-lab/fixed-window`, `GET /rate-limit-lab/sliding-window`, `GET /rate-limit-lab/redis-sliding-window`) returning standard `X-RateLimit-*` headers and `429 Too Many Requests`.
- Added a 2nd NestJS container (`app2` on `localhost:3001`, `SERVER_NAME=server-2`) in `docker-compose.yml` sharing the same Redis container as `app` (`localhost:3000`, `SERVER_NAME=server-1`).
- Verified all 3 stages live:
  - **Fixed Window Counter:** Enforces `5 req / 10s` with `429` blocking (has boundary-burst flaw)
  - **Sliding Window Log:** Verified rolling 10s timeline (`t=0s, 2s, 10.5s`) — opens 1 slot at a time, prevents boundary bursts
  - **Distributed Redis (`ZSET`) Across 2 Servers:** Proved In-Memory allows `10` requests across 2 servers (2x bypass), while Shared Redis enforces the exact `5`-request cap seamlessly across `server-1` and `server-2`
- Documented full results & visualizations in [docs/rate-limit.md](docs/rate-limit.md).

## 9. Completed Lab 4 — Concurrency, Locking & Idempotency
- Added `Product` (with `version` column) and `idempotencyRecord` Prisma models via `npx prisma migrate dev --name add_concurrency_lab`.
- Built `src/concurrency-lab/` module (`POST /concurrency-lab/reset`, `test-race-condition`, `test-pessimistic-lock`, `test-optimistic-lock`, `buy-idempotent`).
- Verified all 4 experiments live on PostgreSQL (5 iPhones, 20 simultaneous buyers):
  - **Race Condition (Unsafe):** `20` orders confirmed, `stock: -15` (`15` oversold!) 💥
  - **Pessimistic Lock (`SELECT ... FOR UPDATE`):** `5` confirmed, `15` sold out, `stock: 0`, `0` retries (`160.5 ms`) ✅
  - **Optimistic Lock (`version` column + retry):** `5` confirmed, `15` sold out, `stock: 0`, `64` conflict retries (`164.9 ms`) ✅
  - **Idempotency Keys:** 3 retries with the same `Idempotency-Key` deducted stock **only once** (`5 -> 4`, replayed saved receipt on retries 2 & 3) ✅
- Documented full results, charts, and explanations in [docs/concurrency-locking-idempotency.md](docs/concurrency-locking-idempotency.md).

## 10. Completed Lab 5 — Async Processing & Message Queues (BullMQ + Redis)
- Installed `bullmq` and built `src/queue-lab/` (`POST /queue-lab/sync-email`, `POST /queue-lab/async-email`, `GET /queue-lab/failed`, `POST /queue-lab/failed/:id/replay`).
- Verified all 3 queue concepts live across Docker workers:
  - **Sync vs. Async (`202 Accepted`):** `2,000.56 ms` (blocking sync) → **`2.35 ms`** (BullMQ async queue) — **851x faster HTTP response**
  - **Exponential Backoff Retries (`1s -> 2s -> 4s`):** Flaky job (`failTimes=2`) failed twice and auto-succeeded on Attempt 3
  - **Dead-Letter Queue (DLQ) & Replay:** Permanently failed job (`failTimes=3`) safely inspected in `GET /queue-lab/failed` and replayed to completion (`failed: 36 -> 35`, `completed: 16 -> 17`)
- Documented architecture, charts, and live results in [docs/message_queue-with-bullmq.md](docs/message_queue-with-bullmq.md).

## 11. Completed Lab 6 (Capstone) — Production Flash-Sale Order API
- Added `Order` model with composite index `@@index([userId, id])` via `npx prisma migrate dev --name add_flash_sale_orders`.
- Built `src/flash-sale/` combining **all 5 labs** into 3 production endpoints (`GET /flash-sale/products/:id`, `POST /flash-sale/orders`, `GET /flash-sale/orders`).
- Verified end-to-end across both Docker servers (`:3000` & `:3001`):
  - **Cache-Aside:** `15.77 ms` (DB MISS) → **`0.44 ms`** (Redis HIT — **35.8x faster**)
  - **Idempotency + Cache Invalidation:** Duplicate retry returned saved receipt in **`2.86 ms`** without double-charging; product cache immediately invalidated to fresh `stock: 4`
  - **Pessimistic Lock:** 10 buyers on 4 remaining stock → **`4` confirmed, `6` rejected (`409 Sold Out`), `0` oversold**
  - **Distributed Rate Limit:** 6 requests split across `:3000` and `:3001` → **6th request blocked with `429 Too Many Requests`**
  - **BullMQ Async Email + Cursor Pagination:** Checkout completed in `31.49 ms` with background receipt worker and cursor-paginated order history
- Documented full architecture & live verification in [docs/capstone-flash-sale.md](docs/capstone-flash-sale.md).

---

## Daily Docker Commands
```powershell
# Start containers in background
docker compose up -d

# Rebuild & start (after installing npm packages or changing Prisma schema)
docker compose up --build -d

# View live app logs (Ctrl+C only closes the log viewer)
docker compose logs -f app

# Stop containers (data stays safe in volumes)
docker compose down
```

---

## Redis Caching Concepts (Quick Reference)

> **Simple Analogy:** **PostgreSQL** is a huge **Library** on disk (holds all data permanently, slower to query: ~50 ms). **Redis** is a **Sticky Note on your desk** in RAM (small and temporary, instant to read: ~1 ms).

| Concept | Simple Definition |
| :--- | :--- |
| **Cache HIT** | The requested data is **found in Redis** — returned immediately (~1 ms) without querying PostgreSQL. |
| **Cache MISS** | The requested data is **not in Redis** — the app must query PostgreSQL (~50 ms) and then store the result in Redis for future requests. |
| **Cache-Aside Pattern** | The standard 3-step caching flow: **1)** Check Redis → **2)** If HIT, return it → **3)** If MISS, query PostgreSQL, save the result to Redis, and return it. |
| **TTL (Time To Live)** | An automatic **expiration timer** on a Redis key (e.g., `30s`). Once expired, Redis deletes the key to free RAM and avoid permanently stale data. |
| **Cache Invalidation** | **Deleting (`DEL`) or updating a Redis key** immediately when the underlying data changes (`UPDATE`/`DELETE`) in PostgreSQL so users don't see old (stale) data. |
| **Cache Stampede (Thundering Herd)** | When a hot cache key expires and many concurrent requests all get a Cache MISS at the exact same millisecond, slamming PostgreSQL simultaneously. Solved by using a **Redis lock** so only **1 request** queries PostgreSQL while others wait and read the fresh cache. |

---

## Concurrency, Locking & Idempotency (Quick Reference)

> **Key Distinction:**
> - **Locking** protects against **many DIFFERENT users** modifying the **same row** at the exact same moment (e.g., 20 buyers fighting over 5 iPhones).
> - **Idempotency** protects against **1 SAME user** sending the **exact same request multiple times** (e.g., double-click or mobile network retry).

### 1. Race Condition (Lost Update)
When two requests read `stock = 5` at the same time before either saves, both check `5 > 0` and both write `5 - 1 = 4` — confirming **2 orders** while stock only drops by **1** (causing overselling, negative inventory, or double withdrawals).
- **Important:** Wrapping queries in a normal PostgreSQL transaction (`BEGIN ... COMMIT`) is **not enough** by itself — under PostgreSQL's default `Read Committed` isolation level, two concurrent transactions can still read the same initial `stock = 5`.

### 2. Pessimistic Locking vs. Optimistic Locking

| Strategy | Mental Model | How It Works | Pros | Cons | Best For |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Pessimistic Lock** | *"Lock the bathroom door"* | Inside a transaction, run `SELECT ... FOR UPDATE` on the row. Other buyers wait in line until `COMMIT`. | 100% accurate, zero retries, zero overselling | Waiting queue under heavy load; deadlock risk if locking multiple rows out of order | Flash sales, bank transfers, cinema/flight seats (**high conflict**) |
| **Optimistic Lock** | *"Check version before saving"* | Add a `version` column. Update with `WHERE id = 1 AND version = 1` (incrementing `version`). If `0` rows updated, retry. | No DB row locks, no deadlocks, fast when conflicts are rare | Many wasted retries if 100 users hit 1 item simultaneously | User profiles, documents, large catalogs (**low conflict**) |

### 3. Idempotency Keys
- **Problem:** A user clicks **"Pay \$100"**, the server charges them, but Wi-Fi drops before the response arrives — the app retries `POST /pay` and charges them **\$200**.
- **Solution:** The client sends a unique header (`Idempotency-Key: order-abc-123`).
  - **1st request:** Server processes the payment **once** and saves `{ key, response }` in PostgreSQL.
  - **2nd / 3rd retry (same key):** Server finds the existing key, **skips processing**, and returns the exact saved response.
