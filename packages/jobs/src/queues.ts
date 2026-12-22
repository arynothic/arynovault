import { Queue, Worker, type Job, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";

export const queueNames = { processing: "file-processing", maintenance: "maintenance" } as const;
export const queuePrefix = "cloudvault:jobs";
export type ProcessingJob = "metadata-extraction" | "thumbnail-generation";
export type MaintenanceJob = "outbox-dispatch" | "stale-upload-reaper" | "trash-garbage-collector" | "quota-reconciliation" | "version-pruning";
type VersionData = { versionId: string };
type ScheduleData = Record<string, never>;
export type FileJob = Job<VersionData, unknown, ProcessingJob>;
export type ScheduledJob = Job<ScheduleData, unknown, MaintenanceJob>;
export type EnqueueProcessing = (name: ProcessingJob, id: string, replay?: boolean) => Promise<unknown>;

const jobOptions: JobsOptions = {
  attempts: 5,
  backoff: { type: "exponential", delay: 2000 },
  removeOnComplete: { age: 86_400, count: 5000 },
  removeOnFail: { age: 604_800, count: 5000 },
};

export function createQueues(redisUrl: string, onError: () => void, prefix = queuePrefix) {
  const connection = new Redis(redisUrl, {
    lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 1500, commandTimeout: 2400, enableOfflineQueue: false,
  });
  connection.on("error", onError);
  const options = { connection, prefix, defaultJobOptions: jobOptions };
  const processing = new Queue<VersionData, unknown, ProcessingJob>(queueNames.processing, options);
  const maintenance = new Queue<ScheduleData, unknown, MaintenanceJob>(queueNames.maintenance, options);
  processing.on("error", onError);
  maintenance.on("error", onError);

  return {
    processing,
    maintenance,
    /** Reopen an old job only when the durable processing state still calls for it. */
    async enqueue(name: ProcessingJob, versionId: string, replay = false) {
      const jobId = `${name}-${versionId}`;
      if (replay) {
        const previous = await processing.getJob(jobId);
        const state = await previous?.getState();
        if (previous && (state === "failed" || (state === "completed" && name === "metadata-extraction"))) {
          await previous.retry(state, { resetAttemptsMade: true, resetAttemptsStarted: true });
          return previous;
        }
      }
      return processing.add(name, { versionId }, { jobId });
    },
    async schedule(name: MaintenanceJob, every: number) {
      await maintenance.upsertJobScheduler(name, { every }, { name, data: {}, opts: jobOptions });
    },
    async stats() {
      const counts = async (queue: typeof processing | typeof maintenance) => {
        const values = await queue.getJobCounts("wait", "active", "completed", "failed", "delayed");
        return {
          waiting: values.wait ?? 0, active: values.active ?? 0, completed: values.completed ?? 0,
          failed: values.failed ?? 0, delayed: values.delayed ?? 0,
        };
      };
      const [fileProcessing, housekeeping] = await Promise.all([counts(processing), counts(maintenance)]);
      return { fileProcessing, maintenance: housekeeping };
    },
    async close() {
      await Promise.allSettled([processing.close(), maintenance.close()]);
      connection.disconnect();
    },
  };
}

export function createWorkers(redisUrl: string, processFile: (job: FileJob) => Promise<unknown>,
  maintain: (job: ScheduledJob) => Promise<unknown>, concurrency: number, onError: () => void, prefix = queuePrefix) {
  const connection = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: null });
  connection.on("error", onError);
  const options = { connection, prefix, autorun: false };
  const processing = new Worker<VersionData, unknown, ProcessingJob>(queueNames.processing, processFile, { ...options, concurrency });
  const maintenance = new Worker<ScheduleData, unknown, MaintenanceJob>(queueNames.maintenance, maintain, { ...options, concurrency: 2 });
  processing.on("error", onError);
  maintenance.on("error", onError);
  return {
    processing,
    maintenance,
    async close() {
      await Promise.allSettled([processing.close(), maintenance.close()]);
      connection.disconnect();
    },
  };
}
