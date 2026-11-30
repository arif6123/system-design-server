# Lab 4 Report: Concurrency, Locking & Idempotency

> **Environment:** NestJS + Prisma 7 + PostgreSQL 16 (Docker)
> **Scenario:** Flash Sale with **`5` iPhones in stock** and **`20` buyers clicking "Buy" at the exact same millisecond**

---

## Core Comparison: 20 Simultaneous Buyers on 5 iPhones

| Strategy | Orders Confirmed (Max 5) | Rejected (Sold Out) | Final DB Stock | Oversold | Conflict Retries | Total Time | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. Unsafe (No Lock)** | **`20`** 💥 | `0` | **`-15`** 💥 | **`15`** | `0` | — | **BROKEN (Oversold!)** |
| **2. Pessimistic Lock (`FOR UPDATE`)** | **`5`** ✅ | `15` | **`0`** ✅ | **`0`** | `0` | `160.5 ms` | **SAFE (Best for flash sales)** |
| **3. Optimistic Lock (`version`)** | **`5`** ✅ | `15` | **`0`** ✅ *(v1 → v6)* | **`0`** | **`64`** | `164.9 ms` | **SAFE (Best for low conflict)** |

```mermaid
xychart-beta
    title "Orders Confirmed on 5 iPhones (20 Simultaneous Buyers)"
    x-axis ["Unsafe (No Lock)", "Pessimistic Lock", "Optimistic Lock"]
    y-axis "Orders Confirmed" 0 --> 22
    bar [20, 5, 5]
```

```mermaid
xychart-beta
    title "Final Stock Left in PostgreSQL (Target = 0, Never Negative)"
    x-axis ["Unsafe (No Lock)", "Pessimistic Lock", "Optimistic Lock"]
    y-axis "Stock in DB" -16 --> 6
    bar [-15, 0, 0]
```

---

## 1. Step 1: Race Condition (The Bug)

> **Endpoint:** `POST /concurrency-lab/test-race-condition?stock=5&buyers=20`

### Why It Happened
All 20 buyers checked the shelf (`SELECT stock`) at the exact same millisecond — **all 20 saw `stock = 5`** before anyone saved! Then all 20 subtracted 1 (`5 - 20 = -15`), confirming **20 orders** when only **5 iPhones** existed.

```mermaid
flowchart LR
    B["20 Buyers arrive at 12:00:00.000"] --> R["All 20 read stock = 5 (No Lock!)"]
    R --> P["All 20 pass check (5 > 0) & pause 15ms"]
    P --> U["All 20 run stock = stock - 1"]
    U --> D["Result: 20 Confirmed, Stock = -15 (15 Oversold!)"]
```

---

## 2. Step 2: Pessimistic Locking (`SELECT ... FOR UPDATE`)

> **Endpoint:** `POST /concurrency-lab/test-pessimistic-lock?stock=5&buyers=20`

### How It Fixed the Bug ("Bathroom Door Lock")
Inside `prisma.$transaction`, `SELECT id, stock FROM products WHERE id = 1 FOR UPDATE` puts an **exclusive row lock** on Product #1.
- **Buyer #1** locks row #1, checks stock (`5`), subtracts 1 (`4`), and commits (unlocks).
- **Buyers #2–#20** wait cleanly in line at `FOR UPDATE` until the previous buyer unlocks.
- **Result:** Exactly **`5`** orders confirmed, **`15`** rejected as Sold Out, **`0`** oversold, **`0`** retries, finished in **`160.5 ms`**.

---

## 3. Step 3: Optimistic Locking (`version` Column + Retry)

> **Endpoint:** `POST /concurrency-lab/test-optimistic-lock?stock=5&buyers=20`

### How It Fixed the Bug ("Check Version Before Saving")
No database row lock is held! Every buyer reads `{ stock, version }` freely, then runs an atomic conditional update:
```sql
UPDATE products SET stock = stock - 1, version = version + 1
WHERE id = 1 AND version = <expected_version>
```
- Only **1 buyer** wins each version (`1 → 2 → 3 → 4 → 5 → 6`); all other buyers get `updated.count = 0` and retry.
- **Result:** Exactly **`5`** orders confirmed, **`0`** oversold, `finalVersionInDb: 6`, finished in **`164.9 ms`**.
- **Key insight:** Notice **`totalConflictRetries: 64`**! Under heavy flash-sale contention on 1 hot item, Optimistic Locking triggers many retries — which is why **Pessimistic Lock** is preferred for flash sales/banks, while **Optimistic Lock** shines for rare conflicts (profiles, docs, large catalogs).

---

## 4. Step 4: Idempotency Keys (Safe Retries)

> **Endpoint:** `POST /concurrency-lab/buy-idempotent` with header `idempotency-key`
> **Scenario:** Reset stock to `5`. User clicks "Pay \$100", Wi-Fi lags, and the app retries the **exact same `POST` request 3 times** with `idempotency-key: order-demo-153408`, followed by 1 **new** order (`order-demo-153408-new`).

```mermaid
flowchart LR
    C1["Call 1 (key: order-demo-153408)"] --> NEW["Key not found -> Deduct stock (5 -> 4) & save receipt"]
    C2["Call 2 (SAME key retry)"] --> DUP["Key EXISTS -> Skip DB deduction! Return saved receipt (stock still 4)"]
    C3["Call 3 (SAME key retry)"] --> DUP
    C4["Call 4 (NEW key: order-demo-153408-new)"] --> NEW2["New key -> Deduct stock (4 -> 3) & save receipt"]
```

### Live Observed Trace

| Call | `idempotency-key` | `replayedFromIdempotencyStore` | Charged? | `stockLeftAfterOrder` | `processedAt` |
| :---: | :--- | :---: | :---: | :---: | :---: |
| **1** | `order-demo-153408` | `false` | **Yes (\$100)** ✅ | **`4`** *(5 → 4)* | `09:34:09.290Z` |
| **2 (Retry)** | `order-demo-153408` | **`true`** ✅ | **No (Skipped!)** | **`4`** *(unchanged)* | `09:34:09.290Z` *(same!)* |
| **3 (Retry)** | `order-demo-153408` | **`true`** ✅ | **No (Skipped!)** | **`4`** *(unchanged)* | `09:34:09.290Z` *(same!)* |
| **4 (New Order)** | `order-demo-153408-new` | `false` | **Yes (\$100)** ✅ | **`3`** *(4 → 3)* | `09:34:09.341Z` |

---

<details>
<summary>Raw JSON Evidence (All 4 Live Tests)</summary>

```json
// 1. Race Condition (UNSAFE)
{
  "mode": "UNSAFE (No Locking)",
  "initialStock": 5,
  "concurrentBuyers": 20,
  "ordersConfirmed": 20,
  "rejectedAsSoldOut": 0,
  "finalStockInDb": -15,
  "oversoldCount": 15
}

// 2. Pessimistic Lock
{
  "mode": "PESSIMISTIC LOCK (SELECT ... FOR UPDATE)",
  "initialStock": 5,
  "concurrentBuyers": 20,
  "ordersConfirmed": 5,
  "rejectedAsSoldOut": 15,
  "finalStockInDb": 0,
  "oversoldCount": 0,
  "durationMs": 160.5
}

// 3. Optimistic Lock
{
  "mode": "OPTIMISTIC LOCK (version column + retry)",
  "initialStock": 5,
  "concurrentBuyers": 20,
  "ordersConfirmed": 5,
  "rejectedAsSoldOut": 15,
  "totalConflictRetries": 64,
  "finalStockInDb": 0,
  "finalVersionInDb": 6,
  "oversoldCount": 0,
  "durationMs": 164.9
}

// 4. Idempotency (Call 1 -> Call 2 retry -> Call 4 new key)
// Call 1: replayedFromIdempotencyStore: false | stockLeftAfterOrder: 4 | processedAt: 2026-11-30T09:34:09.290Z
// Call 2: replayedFromIdempotencyStore: true  | stockLeftAfterOrder: 4 | processedAt: 2026-11-30T09:34:09.290Z
// Call 3: replayedFromIdempotencyStore: true  | stockLeftAfterOrder: 4 | processedAt: 2026-11-30T09:34:09.290Z
// Call 4: replayedFromIdempotencyStore: false | stockLeftAfterOrder: 3 | processedAt: 2026-11-30T09:34:09.341Z
```
</details>

### Lab 4 Complete!
1. **Race Condition:** Proved 20 concurrent buyers oversell 5 items (`ordersConfirmed: 20`, `stock: -15`).
2. **Pessimistic Lock (`SELECT ... FOR UPDATE`):** Zero overselling (`ordersConfirmed: 5`, `stock: 0`, `0` retries, `160.5 ms`).
3. **Optimistic Lock (`version` column):** Zero overselling (`ordersConfirmed: 5`, `stock: 0`, `64` conflict retries, `164.9 ms`).
4. **Idempotency Keys:** Retrying the same `POST` 3 times charged & deducted stock **only once** (`stock: 5 → 4`, stayed `4` on retries 2 & 3).
