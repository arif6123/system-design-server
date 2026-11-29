# Lab 3 Report: Rate Limiting

> **Environment:** NestJS + Redis 7 (Docker) | **Policy:** Max `5` requests per `10 seconds` per `userId`

---

## Core Theory (Quick Summary)

- **Why Rate Limiting?** Protects APIs from bots, brute-force logins, buggy retry loops, and runaway infrastructure/API bills by capping how many requests a user or IP can make in a time window.
- **Standard HTTP Contract:**
  - Allowed requests return **`200 OK`** with `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` headers.
  - Requests over the cap return **`429 Too Many Requests`**.

---

## 1. Step 1: Fixed Window Counter (In-Memory)

> **Test Endpoint:** `GET /rate-limit-lab/fixed-window?userId=alice`

### How It Works
Each user gets a `{ count, resetAt }` entry in server memory (`Map`). Inside a 10-second window, requests `1..5` are allowed (`remaining: 4 -> 0`), and request `6+` is rejected with `429 Too Many Requests` until the timer expires.

```mermaid
flowchart LR
    R["GET /rate-limit-lab/fixed-window?userId=alice"] --> W{"Inside current 10s window?"}
    W -->|"No (new or expired)"| F["Reset count = 1, resetAt = now + 10s"] --> OK["200 OK (remaining: 4)"]
    W -->|"Yes"| INC["count = count + 1"]
    INC -->|"count <= 5"| OK2["200 OK + X-RateLimit-* headers"]
    INC -->|"count > 5"| BLOCK["429 Too Many Requests"]
```

### Observed Result

| Request | HTTP Status | `allowed` | `remaining` | `resetInSeconds` | Outcome |
| :--- | :---: | :---: | :---: | :---: | :--- |
| Requests 1–5 | **`200 OK`** ✅ | `true` | `4 → 3 → 2 → 1 → 0` | `10s → ...` | Allowed |
| Request 6+ (within 10s) | **`429 Too Many Requests`** ⛔ | `false` | `0` | `4s` | Blocked until window resets |

<details>
<summary>Raw Output from GET /rate-limit-lab/fixed-window?userId=alice</summary>

```json
// Allowed (200 OK)
{
  "message": "Request allowed",
  "algorithm": "Fixed Window (In-Memory)",
  "userId": "alice",
  "allowed": true,
  "limit": 5,
  "remaining": 3,
  "resetInSeconds": 10
}

// Blocked (429 Too Many Requests)
{
  "statusCode": 429,
  "error": "Too Many Requests",
  "message": "Rate limit exceeded! Try again in 4s.",
  "userId": "alice",
  "allowed": false,
  "limit": 5,
  "remaining": 0,
  "resetInSeconds": 4
}
```
</details>

### Limitations of In-Memory Fixed Window
1. **Boundary Burst Loophole:** A user can send 5 requests at second `9` and 5 more at second `10` = **10 requests in 2 seconds** (2x the limit). *(Solved by Step 2: Sliding Window.)*
2. **Single-Server Only:** Because the `Map` lives in one server's RAM, scaling to 3 servers gives each user `3 x 5 = 15` requests. *(Solved by Step 3: Distributed Redis Rate Limiter.)*

---

## 2. Step 2: Sliding Window Log (In-Memory)

> **Test Endpoint:** `GET /rate-limit-lab/sliding-window?userId=<id>` | **Policy:** Max `5` requests in any **rolling 10-second** period (`now - 10s` → `now`)

### Why It Beats Fixed Window
Instead of resetting all 5 slots at once when a fixed timer ends, Sliding Window remembers the **exact timestamp** of each request. As each old request becomes >10s old, **only that 1 slot frees up** — completely eliminating the boundary burst loophole!

### Live Timed Verification (`t = 0s` → `t = 10.5s`)

| Time | Request | HTTP Status | Visits in Rolling Last 10s | `remaining` | What Happened |
| :---: | :---: | :---: | :---: | :---: | :--- |
| **`0.0s`** | Req 1 | **`200 OK`** ✅ | `1` (`[0s]`) | `4` | 1st visit recorded |
| **`2.0s`** | Req 2–5 | **`200 OK`** ✅ | `2 → 5` (`[0s, 2s, 2s, 2s, 2s]`) | `3 → 0` | Window is now full (5/5) |
| **`2.0s`** | Req 6 | **`429 Blocked`** ⛔ | `5` | `0` | Blocked — must wait `8s` for Req 1 (`0s`) to expire |
| **`10.5s`** | Req 7 | **`200 OK`** ✅ | `5` (`[2s, 2s, 2s, 2s, 10.5s]`) | **`0`** | **Only 1 slot opened** (Req 1 expired, Req 2–5 still count!) |
| **`10.5s`** | Req 8 | **`429 Blocked`** ⛔ | `5` | `0` | **Boundary burst prevented!** Fixed Window would have allowed 5 more here |

```mermaid
flowchart LR
    T1["t = 0s: Req 1 (200 OK)"] --> T2["t = 2s: Req 2..5 (200 OK) + Req 6 (429 Blocked)"]
    T2 --> T3["t = 10.5s: Req 1 expired, Req 2..5 still inside last 10s"]
    T3 --> T4["Req 7 -> 200 OK (only 1 slot opened!)"]
    T4 --> T5["Req 8 -> 429 Blocked (no boundary burst!)"]
```

### Key Takeaway
- At `t = 10.5s`, **Fixed Window** would have wiped the counter to `0` and allowed **5 more requests** (giving 9 requests in 8.5 seconds!).
- **Sliding Window** saw that Requests 2–5 (from `t = 2s`) were still inside the rolling last 10 seconds, so it opened **only 1 slot** (Req 7 ✅) and immediately blocked Req 8 (`429` ⛔).
- **Remaining limitation:** Still stored in one server's RAM (`Map`) → solved in **Step 3 (Distributed Redis Rate Limiter)**.

---

## 3. Step 3: Distributed Sliding Window with Redis (`ZSET`) Across 2 Servers

> **Live Multi-Server Setup:** `app` (`server-1` on `localhost:3000`) + `app2` (`server-2` on `localhost:3001`) both connected to 1 shared Redis container (`REDIS_HOST=redis`).
> **Test Endpoint:** `GET /rate-limit-lab/redis-sliding-window?userId=<id>`

### Architecture: Why Redis Solves Multi-Server Scaling
```mermaid
flowchart LR
    U["User Requests (Limit: 5 / 10s)"]
    U -->|"Req 1, 2, 3"| S1["Server 1 (localhost:3000)"]
    U -->|"Req 4, 5, 6"| S2["Server 2 (localhost:3001)"]
    S1 -->|"ZADD / ZCARD"| R["1 Shared Redis ZSET (ratelimit:sliding:user)"]
    S2 -->|"Reads SAME ZSET -> Req 6 = 429!"| R
```

### Live 2-Server Comparison (Limit = `5` requests / 10s)

| Mode | Server 1 (`:3000`) | Server 2 (`:3001`) | Total Allowed | Enforced Limit (`5`)? |
| :--- | :---: | :---: | :---: | :---: |
| **In-Memory (`Map`)** | Req 1–5 → `200 OK` | Req 6–10 → `200 OK` (separate RAM!) | **`10` requests** ❌ | **Broken (2x bypass!)** |
| **Distributed Redis (`ZSET`)** | Req 1–3 → `200 OK` (`server-1`) | Req 4–5 → `200 OK`, **Req 6 → `429`** (`server-2`) | **`5` requests** ✅ | **Exact limit enforced!** |

```mermaid
xychart-beta
    title "Requests Allowed Across 2 Servers (Policy Limit = 5)"
    x-axis ["In-Memory Map (Broken: 2x bypass)", "Shared Redis ZSET (Exact Limit)"]
    y-axis "Requests Allowed in 10s" 0 --> 12
    bar [10, 5]
```

### Step-by-Step Live Trace (Redis Distributed Across 2 Servers)

| Request | Hit Server | HTTP Status | `remaining` | `recentRequestsInLast10s` |
| :---: | :---: | :---: | :---: | :---: |
| Req 1 | `server-1` (`:3000`) | **`200 OK`** ✅ | `4` | `1` |
| Req 2 | `server-1` (`:3000`) | **`200 OK`** ✅ | `3` | `2` |
| Req 3 | `server-1` (`:3000`) | **`200 OK`** ✅ | `2` | `3` |
| Req 4 | **`server-2` (`:3001`)** | **`200 OK`** ✅ | **`1`** | **`4`** *(saw S1's 3!)* |
| Req 5 | **`server-2` (`:3001`)** | **`200 OK`** ✅ | **`0`** | **`5`** |
| Req 6 | **`server-2` (`:3001`)** | **`429 Blocked`** ⛔ | `0` | `5` |

<details>
<summary>Raw 2-Server Live Test Output (In-Memory vs Redis Distributed)</summary>

```text
=== TEST A: IN-MEMORY ACROSS 2 SERVERS (Limit = 5, Allowed = 10 -> BROKEN) ===
S1(:3000) Req 1..5  | HTTP 200 | remaining: 4 -> 3 -> 2 -> 1 -> 0
S2(:3001) Req 6..10 | HTTP 200 | remaining: 4 -> 3 -> 2 -> 1 -> 0  (Server 2 had empty Map!)

=== TEST B: REDIS DISTRIBUTED ACROSS 2 SERVERS (Limit = 5, Allowed = 5 -> PERFECT) ===
S1(:3000) Req 1 | HTTP 200 | server: server-1 | remaining: 4 | recent: 1
S1(:3000) Req 2 | HTTP 200 | server: server-1 | remaining: 3 | recent: 2
S1(:3000) Req 3 | HTTP 200 | server: server-1 | remaining: 2 | recent: 3
S2(:3001) Req 4 | HTTP 200 | server: server-2 | remaining: 1 | recent: 4
S2(:3001) Req 5 | HTTP 200 | server: server-2 | remaining: 0 | recent: 5
S2(:3001) Req 6 | HTTP 429 | BLOCKED (429)
```
</details>

### Lab 3 Complete!
1. **Fixed Window Counter:** Simple `200 OK` → `429` + `X-RateLimit-*` headers (has boundary-burst loophole).
2. **Sliding Window Log:** Rolling 10s window verified at `t = 0s, 2s, 10.5s` — eliminated boundary burst.
3. **Distributed Redis (`ZSET`) Across 2 Servers:** Proved live that In-Memory lets users bypass limits (`10/5` across 2 servers), while Shared Redis enforces the exact `5/5` limit seamlessly across `server-1` (`:3000`) and `server-2` (`:3001`).
