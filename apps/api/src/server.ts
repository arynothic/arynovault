import { createDatabase, createDriveRepository, createQuotaRepository, createSharingRepository, createUploadRepository, createUserRepository, createVersionRepository } from "@cloudvault/db";
import { createQueues } from "@cloudvault/jobs";
import { createMultipartStorage, createStorageClients, createVersionStorage, readStorageConfig } from "@cloudvault/storage";
import { RedisClient } from "bun";
import { createApi } from "./app";
import { readApiConfig } from "./config";
import { createPasswordService } from "./passwords";
import { createRedisAuthStore } from "./security-store";
import { createShareService } from "./share-service";
import { createUploadProgress } from "./upload-progress";
import { createUploadService } from "./upload-service";
import { createVersionService } from "./version-service";

async function start(maintenance: "uploads" | "versions" | undefined) {
  const config = readApiConfig();
  const storage = createStorageClients(readStorageConfig());
  const database = createDatabase(config.databaseUrl);
  const redis = new RedisClient(config.redisUrl, {
    connectionTimeout: 1500,
    autoReconnect: false,
    enableOfflineQueue: false,
  });
  let connecting: Promise<void> | undefined;
  const redisCommands = {
    async send(command: string, args: string[]): Promise<unknown> {
      if (!redis.connected) {
        connecting ??= redis.connect().finally(() => { connecting = undefined; });
        await connecting;
      }
      return redis.send(command, args);
    },
  };
  const multipart = createMultipartStorage(storage);
  const progress = createUploadProgress(redisCommands);
  const uploads = createUploadService(createUploadRepository(database), multipart, progress, config.uploads);
  const versionStorage = createVersionStorage(storage);
  const versions = createVersionService({
    database, versions: createVersionRepository(database), restores: createUploadRepository(database, "restore"),
    storage: versionStorage, multipart, progress, settings: { ...config.uploads, ...config.versions },
  });
  const closeDependencies = async () => {
    storage.client.destroy();
    if (storage.presigningClient !== storage.client) storage.presigningClient.destroy();
    redis.close();
    await database.end({ timeout: 5 });
  };

  if (maintenance) {
    try {
      if (maintenance === "uploads") {
        const result = await uploads.reapExpired();
        console.info(JSON.stringify({ event: "upload_reap", ...result }));
        if (result.failed.length > 0) process.exitCode = 1;
      } else {
        const result = await versions.maintain();
        console.info(JSON.stringify({ event: "version_maintenance", ...result }));
        if (result.failed.length > 0 || result.expired.failed.length > 0) process.exitCode = 1;
      }
    } finally {
      await closeDependencies();
    }
    return;
  }

  const passwords = await createPasswordService(config.auth.maxPasswordOperations);
  let queues: ReturnType<typeof createQueues> | undefined;
  const app = createApi(config, {
    users: createUserRepository(database),
    drive: createDriveRepository(database),
    uploads,
    versions,
    shares: createShareService(createSharingRepository(database), versionStorage, passwords, config.versions.readUrlSeconds),
    quota: createQuotaRepository(database),
    async queueStats() {
      const current = queues ??= createQueues(config.redisUrl, () => app.log.warn("queue statistics unavailable"));
      try {
        return await current.stats();
      } catch (error) {
        if (queues === current) queues = undefined;
        void current.close();
        throw error;
      }
    },
    authStore: createRedisAuthStore(redisCommands, config.auth.sessionTtlSeconds),
    passwords,
    checkPostgres: async () => database`SELECT 1 FROM users LIMIT 0`,
    checkRedis: async () => {
      if (await redisCommands.send("PING", []) !== "PONG") throw new Error("Redis did not respond to PING.");
    },
  });

  app.addHook("onClose", closeDependencies);
  app.addHook("onClose", async () => queues?.close());

  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    await app.close();
    throw error;
  }

  const close = () => {
    void app.close().catch(() => {
      app.log.error("API shutdown failed");
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
}

if (import.meta.main) {
  try {
    const mode = process.argv.includes("--reap-expired") ? "uploads"
      : process.argv.includes("--maintain-versions") ? "versions" : undefined;
    await start(mode);
  } catch (error) {
    console.error(JSON.stringify({
      level: "error",
      event: "api_start_failed",
      message: error instanceof Error ? error.message : "API startup failed.",
    }));
    process.exitCode = 1;
  }
}
