# Lab 5 Report: Async Processing & Message Queues (BullMQ + Redis)

> **Environment:** NestJS + BullMQ + Redis 7 (Docker, 2 Workers across `app` & `app2`)
> **Endpoints:** `POST /queue-lab/sync-email`, `POST /queue-lab/async-email`, `GET /queue-lab/failed`, `POST /queue-lab/failed/:id/replay`

---

## Core Theory (Coffee Shop / Foodpanda Analogy)

- **Why Message Queues?** Heavy or flaky tasks (sending emails, generating PDFs, resizing videos, calling third-party APIs) take seconds. Running them synchronously freezes the user's HTTP request and causes failures whenever an external service flickers.
- **Producer (Cashier):** Receives the HTTP request, drops a job ticket into Redis (`queue.add`), and replies immediately with **`202 Accepted`** in **~2 ms**.
- **Queue (Order Ticket Rail):** Redis + BullMQ holds waiting jobs safely in order — even during traffic spikes or worker crashes.
- **Worker (Background Barista):** Picks up jobs asynchronously in the background and does the heavy lifting. Running multiple servers (`app` + `app2`) automatically splits jobs across workers in parallel.
- **Exponential Backoff (`1s → 2s → 4s`):** Instead of retrying immediately (which fails again if the external API is still down), BullMQ waits longer between each retry so temporary glitches recover automatically.
- **Dead-Letter Queue (Failed Jobs):** If a job fails all retry attempts, it is **not deleted** — it stays stored in the failed list with its payload and exact error reason so engineers can inspect, fix, and **replay** it later with **zero lost jobs**.

```mermaid
flowchart LR
    U["User Request"] --> P["Producer: POST /queue-lab/async-email"]
    P -->|"202 Accepted (2.35 ms)"| U
    P -->|"queue.add()"| Q["Redis Queue (emails)"]
    Q --> W["Background Worker"]
    W -->|"Success"| DONE["Completed"]
    W -->|"Temporary Error"| R["Retry with Exponential Backoff (1s -> 2s -> 4s)"]
    R --> W
    W -->|"Failed all 3 attempts"| DLQ["Dead-Letter / Failed Queue"]
    DLQ -->|"Fix bug & POST /failed/:id/replay"| Q
```

---

## 1. Sync vs. Async Queue Latency — **851x Faster HTTP Response**

| Mode | HTTP Status | User Wait Time (`durationMs`) | Where 2s Work Runs | Speedup |
| :--- | :---: | :---: | :---: | :---: |
| **Synchronous (`POST /sync-email`)** | `201 Created` | **`2,000.56 ms`** 🐢 | Blocks HTTP request | Baseline |
| **Async Queue (`POST /async-email`)** | **`202 Accepted`** ✅ | **`2.35 ms`** ⚡ | Background Worker | **851x faster HTTP** |

```mermaid
xychart-beta
    title "HTTP Response Time: Sync vs Async Queue (ms - lower is better)"
    x-axis ["Sync Blocking API (2000.56 ms)", "Async BullMQ Queue (2.35 ms)"]
    y-axis "HTTP Duration (ms)" 0 --> 2200
    bar [2000.56, 2.35]
```

> **Key Distinction:** The background work still takes its full time in the Worker — a queue doesn't make the email/PDF work disappear; it moves it **out of the user's HTTP wait time** and protects your server from traffic spikes and external outages.

---

## 2. Exponential Backoff & Dead-Letter Replay (Live Verification)

| Test Case | Job ID | `failTimes` | Enqueue Time | Background Outcome |
| :--- | :---: | :---: | :---: | :--- |
| **Normal Async Job** | `#50` | `0` | `2.35 ms` | Succeeded on Attempt 1 ✅ |
| **Flaky Service (`1s → 2s` backoff)** | `#51` | `2` | `1.15 ms` | Failed Attempt 1 & 2 → **auto-succeeded on Attempt 3** ✅ |
| **Dead-Letter (DLQ) + Replay** | `#52` | `3` | `0.88 ms` | Failed all 3 → landed in DLQ (`failed: 36`) → replayed via `POST /failed/52/replay` → **completed (`completed: 16 → 17`, `failed: 36 → 35`)** ✅ |

<details>
<summary>Raw Live Test Output (Sync, Async, Flaky Retry, DLQ Inspect & Replay)</summary>

```json
// 1. Synchronous (Blocking)
{ "mode": "SYNC (slow)", "email": "sync@test.com", "durationMs": 2000.56 }

// 2. Async Queue (202 Accepted)
{ "mode": "ASYNC QUEUE (fast)", "jobId": "50", "email": "async@test.com", "failTimes": 0, "durationMs": 2.35 }

// 3. Flaky Auto-Retry (fails twice with 1s -> 2s backoff, succeeds on Attempt 3)
{ "mode": "ASYNC QUEUE (fast)", "jobId": "51", "email": "flaky@test.com", "failTimes": 2, "durationMs": 1.15 }

// 4. Permanent Failure -> Dead-Letter Queue (Job #52)
// Before replay: counts = { completed: 16, failed: 36 }, deadLetterFailedJobs includes Job #52 (attemptsMade: 3)
// Replay: POST /queue-lab/failed/52/replay -> { "replayedJobId": "52", "status": "REQUEUED" }
// After replay:  counts = { completed: 17, failed: 35 } (Job #52 completed!)
```
</details>

---

### Lab 5 Complete!
1. **Producer + Queue + Worker:** Dropped HTTP wait time from `2,000.56 ms` → **`2.35 ms`** (**851x faster**).
2. **Exponential Backoff Retries:** Flaky job (`failTimes=2`) automatically recovered on Attempt 3 (`1s → 2s`).
3. **Dead-Letter Queue & Replay:** Permanently failed Job `#52` was safely inspected in `GET /queue-lab/failed` and replayed to completion (`failed: 36 → 35`, `completed: 16 → 17`).
