# Lab 2 Report: Redis Caching Patterns

> **Environment:** NestJS + Prisma 7 + PostgreSQL 16 + Redis 7 (Docker) | **Dataset:** `100,000` rows in `posts`
> **Test Endpoint:** `GET /cache-lab/stats` (`groupBy` aggregation across all 100k rows)

---

## Core Theory (Quick Summary)

- **Why Caching?** Even with database indexes, heavy aggregations (`COUNT`, `SUM`, `AVG`, `MAX` across 100,000 rows) still take ~30–140 ms in PostgreSQL. Storing the computed result in **Redis (RAM)** drops read latency to **~1–2 ms**.
- **Cache-Aside Pattern:** The app checks Redis first (`GET key`). On a **Cache HIT**, it returns immediately. On a **Cache MISS**, it queries PostgreSQL, writes the result into Redis (`SET key value EX 30`), and returns it.
- **TTL (Time To Live):** An expiration timer on each Redis key (here `30s`). Once expired, Redis automatically deletes the key so RAM stays bounded and data refreshes periodically.

```mermaid
flowchart LR
    R["GET /cache-lab/stats"] --> C{"Redis GET posts:category-stats"}
    C -->|"HIT (found in RAM)"| H["Return immediately (2.02 ms)"]
    C -->|"MISS (empty / TTL expired)"| DB["Query Postgres 100k rows (32.5 - 138.7 ms)"]
    DB --> S["Redis SET with EX 30 (30s TTL)"]
    S --> RET["Return fresh result"]
```

---

## 1. Experiment 1: Cache-Aside Pattern + TTL (`30s`)

### Result Summary — **16x Faster (Warm) / 68.7x Faster (Cold)**

| Call | Stage | Source | Cache Status | Duration | TTL Left | Comparison |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **1st** | First request (cold) | `database` | **MISS** | **`138.73 ms`** | `30s` | Cold Postgres aggregation + cache write |
| **2nd** | 17s later (cached) | **`redis`** | **HIT** ✅ | **`2.02 ms`** | `13s` | **68.7x faster** than cold / **16.1x faster** than warm DB |
| **3rd** | After 30s TTL expired | `database` | **MISS** | **`32.50 ms`** | `30s` | Key auto-expired → refreshed from warm Postgres |

```mermaid
xychart-beta
    title "Category Stats Latency on 100k Rows (ms - lower is better)"
    x-axis ["1st Call: Cold MISS (DB)", "2nd Call: HIT (Redis)", "3rd Call: Post-TTL MISS (DB)"]
    y-axis "Duration (ms)" 0 --> 150
    bar [138.73, 2.02, 32.5]
```

<details>
<summary>Raw JSON Evidence (1st MISS -> 2nd HIT -> 3rd Post-TTL MISS)</summary>

```json
// 1st Call — Cold Cache MISS
{
  "source": "database",
  "cacheStatus": "MISS",
  "duration": 138.73,
  "ttlRemainingSeconds": 30
}

// 2nd Call (17s later) — Cache HIT
{
  "source": "redis",
  "cacheStatus": "HIT",
  "duration": 2.02,
  "ttlRemainingSeconds": 13
}

// 3rd Call (after 30s TTL expired) — Warm Cache MISS
{
  "source": "database",
  "cacheStatus": "MISS",
  "duration": 32.5,
  "ttlRemainingSeconds": 30
}
```
</details>

### Key Takeaway
- **Cache-Aside + TTL** turned a `32.5 ms`–`138.7 ms` PostgreSQL aggregation into a **`2.02 ms`** Redis RAM read (**16x–68x faster**) while eliminating repeated CPU load on PostgreSQL.
- The **30-second TTL** automatically evicted the key (`30s` → `13s` → expired), forcing a fresh reload on the 3rd call without manual intervention.

---

## 2. Experiment 2: Cache Invalidation (Solving Stale Data)

> **Test Endpoint:** `PATCH /cache-lab/posts/:id/views?views=<n>&invalidate=<true|false>`

### Theory — Why Invalidation Matters
When data is updated in PostgreSQL while a cached copy is still alive in Redis, users receive **stale (outdated) data** until the TTL expires. **Cache Invalidation** deletes (`DEL`) the affected Redis key immediately after the database write so the next read fetches fresh data.

```mermaid
flowchart LR
    U["PATCH /cache-lab/posts/1/views (views = 2,000,000)"] --> DB["Update PostgreSQL"]
    DB -->|"invalidate=false"| STALE["Redis keeps old key -> Next GET returns STALE data until TTL expires"]
    DB -->|"invalidate=true"| DEL["Redis DEL posts:category-stats (cacheKeyDeleted: true)"]
    DEL --> FRESH["Next GET -> Cache MISS -> Fresh data (_max.views = 2,000,000)"]
```

### Observed Result (`invalidate=true`)

| Step | Action | Cache Status | `caching._max.views` | `caching._sum.views` |
| :--- | :--- | :---: | :---: | :---: |
| **Before** | `GET /cache-lab/stats` (cached in Redis) | `MISS` → cached (`30s`) | `49,998` | `500,632,137` |
| **Write** | `PATCH /posts/1/views?views=2000000&invalidate=true` | `cacheKeyDeleted: true` | Updated in DB | Updated in DB |
| **After** | `GET /cache-lab/stats` (immediately after) | **`MISS`** (`36.5 ms`) | **`2,000,000`** ✅ | **`502,632,126`** ✅ |

### Common Invalidation Strategies
1. **Delete on Write (`redis.del`)** *(used here)* — simple, avoids write-order race conditions.
2. **Write-Through (`redis.set`)** — overwrites Redis on every write (best for single-item keys like `post:1`).
3. **TTL-Only (Eventual Consistency)** — skip manual invalidation when slightly stale numbers are acceptable (e.g., view counters, public dashboards).

---

## 3. Experiment 3: Cache Stampede Protection (`SET NX PX` Lock)

> **Test Endpoint:** `GET /cache-lab/stampede-test?concurrency=100` | **Scenario:** 100 concurrent users hit an empty/expired cache at the exact same millisecond.

### Theory (Fridge + Pizza Analogy)
- **Without Lock (Normal Redis):** While Request #1 is waiting ~40 ms for PostgreSQL to reply, Requests #2–#100 also see an empty cache and **all 100 slam PostgreSQL at once**.
- **With Redis Distributed Lock (`SET lockKey 1 PX 5000 NX`):** Request #1 sticks an atomic `"Already ordered — wait!"` key in Redis *before* calling PostgreSQL. Only **1 request** queries PostgreSQL; the other **99 wait 50 ms** and read the fresh Redis cache. (`PX 5000` auto-expires the lock so a crash never causes a deadlock.)

### Result Summary — **99% Fewer DB Queries & 5.7x Faster Under 100 Concurrent Requests**

| Metric | Without Lock (Cache Stampede) | With Redis Lock (`SET NX PX`) | Improvement |
| :--- | :---: | :---: | :---: |
| **Concurrent Requests** | `100` | `100` | Same traffic |
| **PostgreSQL Queries Hit** | **`100`** 💥 | **`1`** ✅ | **99% DB load eliminated** |
| **Total Time (all 100)** | **`406.54 ms`** | **`71.25 ms`** | **5.7x faster** |

```mermaid
xychart-beta
    title "100 Concurrent Cache Misses: Postgres Queries Hit"
    x-axis ["Without Lock (Stampede)", "With Redis Lock (SET NX PX)"]
    y-axis "PostgreSQL Queries" 0 --> 110
    bar [100, 1]
```

```mermaid
xychart-beta
    title "100 Concurrent Cache Misses: Total Time (ms)"
    x-axis ["Without Lock (406.54 ms)", "With Redis Lock (71.25 ms)"]
    y-axis "Duration (ms)" 0 --> 450
    bar [406.54, 71.25]
```

<details>
<summary>Raw Output from GET /cache-lab/stampede-test?concurrency=100</summary>

```json
{
  "concurrentRequests": 100,
  "withoutLock": {
    "postgresQueriesExecuted": 100,
    "totalDurationMs": 406.54
  },
  "withRedisLock": {
    "postgresQueriesExecuted": 1,
    "totalDurationMs": 71.25
  },
  "dbLoadReduction": "99% fewer Postgres queries"
}
```
</details>

---

## 4. Caching Trade-Offs (When NOT to Cache)
- **RAM Cost:** RAM is much more expensive and smaller than disk; always set a **TTL** and a memory eviction policy (like `allkeys-lru`).
- **Stale Data Risk:** Don't cache strict real-time financial balances or inventory counts without careful invalidation.
- **Write-Heavy / Unique Data:** Caching data that changes every second or is only read once (e.g., unique search queries) wastes RAM and adds latency.

### Lab 2 Complete!
1. **Cache-Aside + TTL:** `32.5–138.7 ms` (DB) → **`2.02 ms`** (Redis) — **16x–68x faster**
2. **Cache Invalidation:** Deleted stale key on `PATCH` (`cacheKeyDeleted: true`) → immediate fresh read
3. **Cache Stampede Protection:** `100` Postgres hits (`406.54 ms`) → **`1` Postgres hit (`71.25 ms`)** — **99% fewer DB queries, 5.7x faster**
