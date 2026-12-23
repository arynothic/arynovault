import { rm } from "node:fs/promises";
import { createDatabase } from "@cloudvault/db";
import { createQueues, createWorkers, uploadProgressKey } from "@cloudvault/jobs";
import { createMultipartStorage, createProcessingStorage, createStorageClients, readStorageConfig } from "@cloudvault/storage";
import { RedisClient } from "bun";
import { readWorkerConfig } from "./config";
import { createMaintenanceProcessor } from "./maintenance";
import { createFileProcessor } from "./processing";

function log(event: string, data: Record<string, unknown> = {}) {
  console.info(JSON.stringify({ time: new Date().toISOString(), service: "worker", event, ...data }));
}

async function start() {
  const config = readWorkerConfig();
  const readyFile = process.env.WORKER_READY_FILE;
  const storage = createStorageClients(readStorageConfig());
  const database = createDatabase(config.databaseUrl);
  const onRedisError = () => log("queue_connection_error", { level: "error" });
  const queues = createQueues(config.redisUrl, onRedisError);
  const redis = new RedisClient(config.redisUrl, { connectionTimeout: 1000, maxRetries: 1, autoReconnect: false });
  let connecting: Promise<void> | undefined;
  const progress = {
    async clear(id: string) {
      try {
        if (!redis.connected) {
          connecting ??= redis.connect().finally(() => { connecting = undefined; });
          await connecting;
        }
        await redis.del(uploadProgressKey(id));
      } catch {
        // Terminal states use PostgreSQL. Cached part progress expires independently.
      }
    },
  };
  const processFile = createFileProcessor(database, createProcessingStorage(storage), queues.enqueue);
  const maintain = createMaintenanceProcessor(database, createMultipartStorage(storage), progress, queues.enqueue, config);
  const workers = createWorkers(config.redisUrl, processFile, maintain, config.concurrency, onRedisError);
  workers.processing.on("completed", (job, result) => log("file_job_completed", {
    job: job.name, id: job.id, versionId: job.data.versionId, result,
  }));
  workers.processing.on("failed", (job, error) => log("file_job_failed", {
    level: "error", job: job?.name, id: job?.id, versionId: job?.data.versionId, attempts: job?.attemptsMade, error: error.name,
  }));
  workers.maintenance.on("completed", (job, result) => log("maintenance_job_completed", { job: job.name, id: job.id, result }));
  workers.maintenance.on("failed", (job) => log("maintenance_job_failed", {
    level: "error", job: job?.name, id: job?.id, attempts: job?.attemptsMade,
  }));

  let closing: Promise<void> | undefined;
  function shutdown() {
    closing ??= (async () => {
      if (readyFile) await rm(readyFile, { force: true }).catch(() => log("worker_ready_file_remove_failed", { level: "error" }));
      await workers.close();
      await queues.close();
      redis.close();
      storage.client.destroy();
      if (storage.presigningClient !== storage.client) storage.presigningClient.destroy();
      await database.end({ timeout: 5 });
    })();
    return closing;
  }

  const stop = () => { void shutdown().catch(() => { process.exitCode = 1; }); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    await database`SELECT metadata, processing_error FROM file_versions LIMIT 0`;
    await queues.schedule("outbox-dispatch", 3000);
    await queues.schedule("stale-upload-reaper", 60_000);
    await queues.schedule("trash-garbage-collector", 5 * 60_000);
    await queues.schedule("quota-reconciliation", 60 * 60_000);
    if (config.pruneDays > 0) await queues.schedule("version-pruning", 60 * 60_000);
    else await queues.maintenance.removeJobScheduler("version-pruning");
    if (readyFile) {
      await Promise.all([workers.processing.waitUntilReady(), workers.maintenance.waitUntilReady()]);
      if (!closing) await Bun.write(readyFile, String(process.pid));
    }
    if (!closing) {
      log("worker_started", { concurrency: config.concurrency });
      await Promise.all([workers.processing.run(), workers.maintenance.run()]);
    }
  } finally {
    await shutdown();
  }
}

if (import.meta.main) {
  void start().catch((error: unknown) => {
    log("worker_start_failed", { level: "error", error: error instanceof Error ? error.name : "UnknownError" });
    process.exitCode = 1;
  });
}
