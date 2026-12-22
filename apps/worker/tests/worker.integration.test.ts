import { createDatabase, databaseUrl } from "@cloudvault/db";
import { createQueues, createWorkers } from "@cloudvault/jobs";
import { createMultipartStorage, createProcessingStorage, createStorageClients, readStorageConfig, thumbnailObjectKey } from "@cloudvault/storage";
import { RedisClient } from "bun";
import { expect, test } from "bun:test";
import { migrate } from "../../../packages/db/src/migrate";
import { createUploadProgress } from "../../api/src/upload-progress";
import { verifyWorker } from "./worker-scenarios";

const enabled = process.env.CLOUDVAULT_INTEGRATION === "1";

test.skipIf(!enabled)("workers verify versions, generate WebP, reap reservations, repair quota, and purge against PostgreSQL and MinIO", async () => {
  const connection = databaseUrl(process.env.DATABASE_URL);
  const schema = `cloudvault_worker_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = createDatabase(connection.href);
  connection.searchParams.set("search_path", schema);
  const database = createDatabase(connection.href);
  const redis = new RedisClient(process.env.REDIS_URL ?? "redis://localhost:6379", { connectionTimeout: 2000, maxRetries: 1 });
  const clients = createStorageClients(readStorageConfig());
  const storage = createMultipartStorage(clients);
  const progress = createUploadProgress(redis);

  try {
    await admin`CREATE SCHEMA ${admin(schema)}`;
    await migrate(database);
    await verifyWorker(database, {
      storage, progress, processing: createProcessingStorage(clients),
      async transfer(url, bytes) {
        const response = await fetch(url, { method: "PUT", body: bytes });
        const etag = response.headers.get("ETag");
        if (!response.ok || !etag) throw new Error(`MinIO PUT failed with HTTP ${response.status}.`);
        return etag;
      },
    });
  } finally {
    try {
      const objects = await database<{ id: string; ownerId: string; key: string }[]>`
        SELECT id, owner_id AS "ownerId", object_key AS key FROM upload_sessions
      `;
      for (const { id, ownerId, key } of objects) {
        await progress.clear(id);
        for (const multipartId of await storage.findMultipart(key)) await storage.abort(key, multipartId);
        for (const objectKey of [key, thumbnailObjectKey(ownerId, id)]) {
          const object = await storage.head(objectKey);
          if (object) await storage.deleteUnpublished(objectKey, object.providerVersionId);
        }
      }
    } finally {
      redis.close();
      clients.client.destroy();
      if (clients.presigningClient !== clients.client) clients.presigningClient.destroy();
      await database.end();
      try {
        await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`;
      } finally {
        await admin.end();
      }
    }
  }
}, 45_000);

test.skipIf(!enabled)("BullMQ retries, deduplicates, schedules, and reports failed jobs in Redis", async () => {
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
  const prefix = `cloudvault:test:${crypto.randomUUID()}`;
  const errors = () => undefined;
  const queues = createQueues(redisUrl, errors, prefix);
  const successId = crypto.randomUUID();
  const failureId = crypto.randomUUID();
  const workers = createWorkers(redisUrl, async (job) => {
    if (job.data.versionId === failureId || job.attemptsMade === 0) throw new Error("Fixture retry.");
    return "ready";
  }, async () => "scheduled", 1, errors, prefix);
  const loops: Promise<void>[] = [];

  try {
    await queues.schedule("outbox-dispatch", 1000);
    const first = await queues.enqueue("metadata-extraction", successId);
    const duplicate = await queues.enqueue("metadata-extraction", successId);
    expect(duplicate.id).toBe(first.id);
    const failure = await queues.processing.add("thumbnail-generation", { versionId: failureId }, { attempts: 2 });
    expect((await queues.stats()).fileProcessing.waiting).toBe(2);
    loops.push(workers.processing.run(), workers.maintenance.run());
    for (let attempt = 0; attempt < 45; attempt++) {
      const { fileProcessing, maintenance } = await queues.stats();
      if (fileProcessing.completed === 1 && fileProcessing.failed === 1 && maintenance.completed >= 1) break;
      await Bun.sleep(200);
    }
    expect(await first.getState()).toBe("completed");
    expect(await failure.getState()).toBe("failed");
    expect((await queues.processing.getJob(first.id ?? ""))?.attemptsMade).toBe(2);
    expect((await queues.stats()).maintenance.completed).toBeGreaterThan(0);
  } finally {
    await workers.close();
    await Promise.allSettled(loops);
    try {
      await queues.maintenance.removeJobScheduler("outbox-dispatch");
      await queues.processing.obliterate({ force: true });
      await queues.maintenance.obliterate({ force: true });
    } finally {
      await queues.close();
    }
  }
}, 20_000);
