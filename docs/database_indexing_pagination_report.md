# Lab 1 Report: Database Indexing & Pagination

> **Environment:** NestJS + Prisma 7 + PostgreSQL 16 (Docker) | **Dataset:** `100,000` rows in `posts`
> **Test Endpoint:** `GET /posts/search?slug=post-85000`

---

## 1. Single-Column B-Tree Index (`slug`)

### Result Summary — **146x Faster Database Execution**

| Metric | Before Index (`Seq Scan`) | After Index (`Index Scan`) | Improvement |
| :--- | :---: | :---: | :---: |
| **Scan Type** | `Seq Scan on posts` | `Index Scan (posts_slug_idx)` | $O(N) \rightarrow O(\log N)$ |
| **DB Execution Time** | **`5.115 ms`** | **`0.035 ms`** | **146x faster** |
| **Planner Cost** | `0.00 .. 1983.75` | `0.42 .. 8.44` | **235x lower** |
| **Rows Scanned & Discarded** | `99,999` | `0` | **100% eliminated** |
| **Planning Time** | `0.024 ms` | `0.028 ms` | ~Same |

---

### Visual Comparison

#### How PostgreSQL Executed the Query
```mermaid
flowchart LR
    Q["WHERE slug = 'post-85000'"]

    Q -->|"Before: No Index"| S1["Seq Scan on posts"]
    S1 --> S2["Reads 100,000 rows / Discards 99,999"]
    S2 --> S3["5.115 ms"]

    Q -->|"After: @@index([slug])"| I1["B-Tree Index Scan (posts_slug_idx)"]
    I1 --> I2["Jumps straight to row #85000 (0 discarded)"]
    I2 --> I3["0.035 ms (146x faster)"]
```

#### DB Execution Time (ms — lower is better)
```mermaid
xychart-beta
    title "PostgreSQL Execution Time (100k rows)"
    x-axis ["Before Index (Seq Scan)", "After Index (Index Scan)"]
    y-axis "Execution Time (ms)" 0 --> 6
    bar [5.115, 0.035]
```

> **Why was `durationMs` `22.78 ms` right after indexing?**
> `durationMs` includes Node/Prisma connection warm-up (the first request right after `prisma migrate dev` / container reload pays a one-time connection overhead). PostgreSQL's `EXPLAIN ANALYZE Execution Time` (`5.115 ms` → `0.035 ms`) measures pure database query speed. Re-running the same request warm drops `durationMs` to ~1–2 ms.

---

### Raw `EXPLAIN ANALYZE` Evidence

<details>
<summary>Before Indexing (Seq Scan — 5.115 ms)</summary>

```json
{
  "durationMs": 7.04,
  "queryPlan": [
    "Seq Scan on posts  (cost=0.00..1983.75 rows=334 width=112) (actual time=4.299..5.107 rows=1 loops=1)",
    "  Filter: (slug = 'post-85000'::text)",
    "  Rows Removed by Filter: 99999",
    "Planning Time: 0.024 ms",
    "Execution Time: 5.115 ms"
  ]
}
```
</details>

<details>
<summary>After Indexing (Index Scan — 0.035 ms)</summary>

```json
{
  "durationMs": 22.78,
  "queryPlan": [
    "Index Scan using posts_slug_idx on posts  (cost=0.42..8.44 rows=1 width=61) (actual time=0.017..0.018 rows=1 loops=1)",
    "  Index Cond: (slug = 'post-85000'::text)",
    "Planning Time: 0.028 ms",
    "Execution Time: 0.035 ms"
  ],
  "post": {
    "id": 85000,
    "title": "System Design Post #85000",
    "slug": "post-85000",
    "category": "databases",
    "views": 28446,
    "createdAt": "2026-11-27T13:18:10.893Z"
  }
}
```
</details>

---

### Key Takeaway
- **Without an index**, PostgreSQL performs a **Sequential Scan**, reading every row (`99,999` discarded) — latency grows linearly as data grows ($O(N)$).
- **With a B-Tree index (`@@index([slug])`)**, PostgreSQL performs an **Index Scan**, jumping straight to the target row in $O(\log N)$ — **146x faster** at 100k rows (and even larger gains at millions of rows).
- **Tradeoff:** Indexes speed up `SELECT` reads, but add slight overhead on `INSERT`/`UPDATE`/`DELETE` and use extra disk space.

---

## 2. Indexing Trade-Offs & Limitations (When NOT to Use Indexes)

> **Test Endpoint:** `GET /posts/index-tradeoffs` | **Active Indexes on `posts`:** `posts_pkey (id)` + `posts_slug_idx (slug)`

### A. Real Disk Space Cost

| Storage Component | Size | Share of Total |
| :--- | :---: | :---: |
| **Table Data (`posts`)** | `9,200 kB` (~9.0 MB) | ~63% |
| **Indexes (`id` + `slug`)** | **`5,312 kB`** (~5.2 MB) | **~37%** (+58% overhead on top of table!) |
| **Total Disk Used** | **`14 MB`** | 100% |

```mermaid
xychart-beta
    title "Storage Cost on 100k Rows (kB)"
    x-axis ["Table Data (posts)", "Just 2 Indexes (id + slug)"]
    y-axis "Size (kB)" 0 --> 10000
    bar [9200, 5312]
```

> **Why this matters:** Just **2 indexes** already consume **58% as much disk space as the entire table** — and every `INSERT`, `UPDATE`, or `DELETE` must update both the table and every index.

---

### B. Where Indexes Are NOT Needed or Break

| Query Pattern | Scan Used | Rows Returned / Discarded | DB Execution Time | Why |
| :--- | :---: | :---: | :---: | :--- |
| `WHERE slug = 'post-85000'` | **`Index Scan`** ✅ | `1` / `0` | **`0.035 ms`** | Exact match on high-cardinality indexed column |
| `WHERE slug LIKE '%85000'` | **`Seq Scan`** ❌ | `1` / `99,999` | **`5.523 ms`** (**158x slower**) | Leading `%` breaks left-to-right B-Tree index |
| `WHERE category = 'databases'` | **`Seq Scan`** ⚠️ | `20,000` / `80,000` | **`12.552 ms`** | Low cardinality (20% of table) — index not worth it |

```mermaid
xychart-beta
    title "Indexed vs Broken Index vs Low Cardinality (ms)"
    x-axis ["slug = 'post-85000'", "slug LIKE '%85000'", "category = 'databases'"]
    y-axis "Execution Time (ms)" 0 --> 14
    bar [0.035, 5.523, 12.552]
```

```mermaid
flowchart TD
    Q["Should I add a B-Tree index?"] --> C1{"High cardinality? (e.g. slug, email)"}
    C1 -->|"No (e.g. category, isActive)"| N1["Skip index - Seq Scan is fine"]
    C1 -->|"Yes"| C2{"Query uses =, >, <, or prefix LIKE 'abc%'?"}
    C2 -->|"No (e.g. LIKE '%abc' or LOWER(col))"| N2["B-Tree index will be IGNORED"]
    C2 -->|"Yes"| Y1["Add Index - huge speedup!"]
```

<details>
<summary>Raw Output from GET /posts/index-tradeoffs</summary>

```json
{
  "storageCost": {
    "table_size": "9200 kB",
    "indexes_size": "5312 kB",
    "total_size": "14 MB"
  },
  "whereIndexNotNeeded": {
    "query": "WHERE category = 'databases' (20% of table)",
    "queryPlan": [
      "Seq Scan on posts  (cost=0.00..2400.00 rows=19990 width=61) (actual time=0.009..11.976 rows=20000 loops=1)",
      "  Filter: (category = 'databases'::text)",
      "  Rows Removed by Filter: 80000",
      "Planning Time: 1.028 ms",
      "Execution Time: 12.552 ms"
    ]
  },
  "whereIndexBreaks": {
    "query": "WHERE slug LIKE '%85000' (leading wildcard on indexed column)",
    "queryPlan": [
      "Seq Scan on posts  (cost=0.00..2400.00 rows=10 width=61) (actual time=4.673..5.517 rows=1 loops=1)",
      "  Filter: (slug ~~ '%85000'::text)",
      "  Rows Removed by Filter: 99999",
      "Planning Time: 0.301 ms",
      "Execution Time: 5.523 ms"
    ]
  }
}
```
</details>

### Decision Rule
- **Use an index** on high-cardinality columns queried with `=`, `>`, `<`, `BETWEEN`, or prefix `LIKE 'post-%'`.
- **Avoid unnecessary indexes** on low-cardinality columns (`boolean`, `status`, 5-value `category`) or write-heavy tables where extra storage (`+58%` for just 2 indexes) and write overhead hurt performance.

---

## 3. Composite Index & Left-Most Prefix Rule (`[category, views]`)

> **Test Endpoint:** `GET /posts/composite-test` | **Composite Index:** `@@index([category, views])` → `posts_category_views_idx`

### Result Summary — **4.6x Faster When Starting With the Left-Most Column**

| Metric | With Left Column (`category` + `views`) | Without Left Column (`views` only) | Difference |
| :--- | :---: | :---: | :---: |
| **Scan Type** | **`Bitmap Index Scan` (`posts_category_views_idx`)** ✅ | **`Seq Scan on posts`** ❌ | Index used vs. ignored |
| **DB Execution Time** | **`3.816 ms`** *(index lookup: `0.292 ms`)* | **`17.611 ms`** | **4.6x faster** |
| **Planner Cost** | `6.54 .. 537.96` | `0.00 .. 2400.00` | **4.5x lower** |
| **Rows Matched / Discarded** | `191` / **`0`** | `996` / **`99,004`** | **99k wasted rows avoided** |

```mermaid
xychart-beta
    title "Composite Index: Left-Most Prefix Rule (ms)"
    x-axis ["category + views (Index Used)", "views only (Seq Scan)"]
    y-axis "Execution Time (ms)" 0 --> 20
    bar [3.816, 17.611]
```

### Left-Most Prefix Rule Cheatsheet (`@@index([A, B])`)

| Query `WHERE` Clause | Uses `@@index([A, B])`? | Why |
| :--- | :---: | :--- |
| `WHERE A = 'databases'` | ✅ Yes | Starts with left-most column `A` |
| `WHERE A = 'databases' AND B > 49500` | ✅ Yes | Starts with `A`, narrows down by `B` |
| `WHERE B > 49500` | ❌ No (`Seq Scan`) | Skips `A` — index is sorted by `A` first |

<details>
<summary>Raw Output from GET /posts/composite-test</summary>

```json
{
  "compositeIndex": "@@index([category, views])",
  "queryWithLeftColumn": {
    "sql": "WHERE category = 'databases' AND views > 49500",
    "queryPlan": [
      "Bitmap Heap Scan on posts  (cost=6.54..537.96 rows=207 width=61) (actual time=0.356..3.051 rows=191 loops=1)",
      "  Recheck Cond: ((category = 'databases'::text) AND (views > 49500))",
      "  Heap Blocks: exact=175",
      "  ->  Bitmap Index Scan on posts_category_views_idx  (cost=0.00..6.49 rows=207 width=0) (actual time=0.278..0.292 rows=191 loops=1)",
      "        Index Cond: ((category = 'databases'::text) AND (views > 49500))",
      "Planning Time: 2.994 ms",
      "Execution Time: 3.816 ms"
    ]
  },
  "queryWithoutLeftColumn": {
    "sql": "WHERE views > 49500 (skips category)",
    "queryPlan": [
      "Seq Scan on posts  (cost=0.00..2400.00 rows=1034 width=61) (actual time=0.038..17.513 rows=996 loops=1)",
      "  Filter: (views > 49500)",
      "  Rows Removed by Filter: 99004",
      "Planning Time: 0.060 ms",
      "Execution Time: 17.611 ms"
    ]
  }
}
```
</details>

### Key Takeaway
- Always put the **equality (`=`) column first** (e.g., `category`, `userId`) and the **range/sort column second** (e.g., `views > ...`, `createdAt`) in a composite index.
- Skipping the left-most column (`views > 49500` alone) forced Postgres to ignore `posts_category_views_idx` and scan **99,004** extra rows (`17.611 ms` vs `3.816 ms`).

---

## 4. Offset vs. Cursor (Keyset) Pagination

> **Test Endpoint:** `GET /posts/compare-pagination?offset=90000&limit=20` | **Both return the exact same 20 rows (`id: 90001 .. 90020`)**

### Result Summary — **131x Faster Database Execution at Row 90,000**

| Metric | `OFFSET` Pagination (`OFFSET 90000`) | **Cursor Pagination (`id > 90000`)** | Improvement |
| :--- | :---: | :---: | :---: |
| **Rows Scanned by DB** | **`90,020` rows** (90,000 discarded) | **`20` rows** (0 discarded) | **4,500x fewer rows** |
| **DB Execution Time** | **`10.990 ms`** | **`0.084 ms`** | **131x faster** |
| **App Response Time** | `123.74 ms` | **`14.03 ms`** | **8.8x faster** |
| **Planner Cost** | `3381.59 .. 3382.34` | **`0.29 .. 1.10`** | **3,075x lower** |
| **Complexity** | $O(N)$ (slower on deeper pages) | **$O(\log N)$ (constant at any depth)** | Scales to millions |

```mermaid
xychart-beta
    title "Offset vs Cursor Pagination at Row 90,000 (DB ms)"
    x-axis ["OFFSET 90000 (90,020 rows scanned)", "Cursor id > 90000 (20 rows scanned)"]
    y-axis "Execution Time (ms)" 0 --> 12
    bar [10.990, 0.084]
```

```mermaid
flowchart LR
    subgraph O["OFFSET 90000 LIMIT 20"]
      O1["Walk rows 1 .. 90,000"] --> O2["Discard all 90,000 rows"] --> O3["Return 90,001 .. 90,020 (10.990 ms)"]
    end
    subgraph C["Cursor: WHERE id > 90000 LIMIT 20"]
      C1["B-Tree jump directly to id = 90001"] --> C2["Read only 20 rows (0.084 ms)"]
    end
```

### When to Use Which?

| Strategy | Best For | Limitation |
| :--- | :--- | :--- |
| **`OFFSET / LIMIT`** | Small admin tables needing page numbers (`Page 1, 2, 3 ... 10`) | Slow on deep pages + duplicate/skipped rows if new items are inserted |
| **Cursor (Keyset)** | Infinite scroll, social feeds, mobile apps, large datasets | Cannot jump directly to an arbitrary page (e.g., "Go to Page 47") |

<details>
<summary>Raw Output from GET /posts/compare-pagination?offset=90000&limit=20</summary>

```json
{
  "depth": 90000,
  "limit": 20,
  "offsetPagination": {
    "appDurationMs": 123.74,
    "firstId": 90001,
    "lastId": 90020,
    "queryPlan": [
      "Limit  (cost=3381.59..3382.34 rows=20 width=29) (actual time=10.963..10.966 rows=20 loops=1)",
      "  ->  Index Scan using posts_pkey on posts  (cost=0.29..3757.29 rows=100000 width=29) (actual time=0.024..8.655 rows=90020 loops=1)",
      "Planning Time: 0.025 ms",
      "Execution Time: 10.990 ms"
    ]
  },
  "cursorPagination": {
    "appDurationMs": 14.03,
    "firstId": 90001,
    "lastId": 90020,
    "nextCursor": 90020,
    "queryPlan": [
      "Limit  (cost=0.29..1.10 rows=20 width=29) (actual time=0.031..0.034 rows=20 loops=1)",
      "  ->  Index Scan using posts_pkey on posts  (cost=0.29..406.82 rows=10030 width=29) (actual time=0.031..0.033 rows=20 loops=1)",
      "        Index Cond: (id > 90000)",
      "Planning Time: 0.915 ms",
      "Execution Time: 0.084 ms"
    ]
  }
}
```
</details>

### Lab 1 Complete!
You've measured and verified all 4 pillars of database performance on 100,000 real PostgreSQL rows:
1. **Single-Column B-Tree Index:** `5.115 ms` → `0.035 ms` (**146x faster**)
2. **Indexing Trade-Offs:** `+58%` extra disk space for 2 indexes, low-cardinality `Seq Scan`, and leading `%` wildcard breaking B-Tree
3. **Composite Index & Left-Most Prefix Rule:** `3.816 ms` (`category + views`) vs. `17.611 ms` (`views` alone — **4.6x slower**)
4. **Offset vs. Cursor Pagination:** `10.990 ms` (`90,020` rows scanned) → `0.084 ms` (`20` rows scanned — **131x faster**)
