import { Injectable, OnModuleDestroy, Logger, OnModuleInit } from "@nestjs/common";
import { Job, Queue, Worker } from "bullmq";




@Injectable()
export class QueueLabService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(QueueLabService.name);

    private queue!: Queue;   // The Order Ticket Rail (lives in Redis)
    private worker!: Worker; // The Background Barista (runs in background)

    onModuleInit() {
        const connection = {
            host: process.env.REDIS_HOST || "localhost",
            port: Number(process.env.REDIS_PORT || "6379"),
        }

        // 1. Create the Queue in Redis (named "emails")
        this.queue = new Queue("emails", { connection });

        // 2. Start the Background Worker listening to "emails"
        this.worker = new Worker(
            'emails',
            async (job) => {
                const attempt = job.attemptsMade + 1; // 1, 2, 3...
                this.logger.log(`☕ Job #${job.id} Attempt ${attempt}/3 for ${job.data.email}...`);

                // Simulate a temporary failure on the first `failTimes` attempts
                if (attempt <= (job.data.failTimes ?? 0)) {
                    throw new Error(`Temporary email error on Attempt ${attempt}!`);
                }

                await new Promise((r) => setTimeout(r, 1000));
                this.logger.log(`✅ Job #${job.id} SUCCEEDED on Attempt ${attempt}!`);
            },
            { connection }, // Connects to the same Redis as the queue
        );

        // Log whenever an attempt fails so you can watch the 1s -> 2s retry delays live
        this.worker.on('failed', (job, err) => {
            this.logger.warn(`❌ Job #${job?.id} failed (attempt ${job?.attemptsMade}): ${err.message}`);
        });
    }

    async onModuleDestroy() {
        await this.worker.close();
        await this.queue.close();
    }
    
    // SLOW WAY: Cashier makes the coffee -> user waits 2,000 ms
    async sendSync(email: string) {
        const start = performance.now();
        await new Promise((r) => setTimeout(r, 2000)); // Slow 2s work in foreground
        return {
            mode: 'SYNC (slow)',
            email,
            durationMs: Number((performance.now() - start).toFixed(2)),
        };
    }

    // FAST WAY: Cashier clips ticket to Redis Queue -> replies in ~5 ms!
    // Configured with 3 attempts + Exponential Backoff (waits 1s -> 2s -> 4s on failures)
    async sendAsync(email: string, failTimes = 0) {
        const start = performance.now();
        const job = await this.queue.add(
            'send-email',
            { email, failTimes },
            {
                attempts: 3, // Try up to 3 times total
                backoff: {
                    type: 'exponential', // Wait 1s -> 2s -> 4s between retries
                    delay: 1000,
                },
            },
        );
        return {
            mode: 'ASYNC QUEUE (fast)',
            jobId: job.id,
            email,
            failTimes,
            durationMs: Number((performance.now() - start).toFixed(2)),
        };
    }

    // STEP 3A: Inspect queue counts + all permanently failed (Dead-Letter) jobs
    async getFailedJobs() {
        const [counts, failed] = await Promise.all([
            this.queue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed'),
            this.queue.getFailed(0, 9), // Grab up to 10 failed (Dead-Letter) jobs
        ]);

        return {
            counts,
            deadLetterFailedJobs: failed.map((job) => ({
                id: job.id,
                email: job.data.email,
                attemptsMade: job.attemptsMade,
                failedReason: job.failedReason,
            })),
        };
    }

    // STEP 3B: Replay a Dead-Letter job after fixing the bug/outage
    async replayFailedJob(jobId: string) {
        const job = await this.queue.getJob(jobId);
        if (!job) {
            return { error: `Job #${jobId} not found` };
        }

        // Fix the issue (failTimes -> 0) and push the job back into the queue!
        await job.updateData({ ...job.data, failTimes: 0 });
        await job.retry();

        return {
            replayedJobId: job.id,
            status: 'REQUEUED',
            note: 'Moved out of Dead-Letter (Failed) back into the queue -> Worker will complete it now!',
        };
    }
}