import { createDatabase, createDriveRepository, createUploadRepository, createUserRepository } from "@cloudvault/db";
import { createMultipartStorage, createStorageClients, readStorageConfig } from "@cloudvault/storage";
import { RedisClient } from "bun";
import { createApi } from "./app";
import { readApiConfig } from "./config";
import { createPasswordService } from "./passwords";
import { createRedisAuthStore } from "./security-store";
import { createUploadProgress } from "./upload-progress";
import { createUploadService } from "./upload-service";

async function start(reapOnly: boolean) {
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
  const uploads = createUploadService(createUploadRepository(database), createMultipartStorage(storage),
    createUploadProgress(redisCommands), config.uploads);
  const closeDependencies = async () => {
    storage.client.destroy();
    if (storage.presigningClient !== storage.client) storage.presigningClient.destroy();
    redis.close();
    await database.end({ timeout: 5 });
  };

  if (reapOnly) {
    try {
      const result = await uploads.reapExpired();
      console.info(JSON.stringify({ event: "upload_reap", ...result }));
      if (result.failed.length > 0) process.exitCode = 1;
    } finally {
      await closeDependencies();
    }
    return;
  }

  const passwords = await createPasswordService(config.auth.maxPasswordOperations);
  const app = createApi(config, {
    users: createUserRepository(database),
    drive: createDriveRepository(database),
    uploads,
    authStore: createRedisAuthStore(redisCommands, config.auth.sessionTtlSeconds),
    passwords,
    checkPostgres: async () => database`SELECT 1 FROM users LIMIT 0`,
    checkRedis: async () => {
      if (await redisCommands.send("PING", []) !== "PONG") throw new Error("Redis did not respond to PING.");
    },
  });

  app.addHook("onClose", closeDependencies);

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
    await start(process.argv.includes("--reap-expired"));
  } catch (error) {
    console.error(JSON.stringify({
      level: "error",
      event: "api_start_failed",
      message: error instanceof Error ? error.message : "API startup failed.",
    }));
    process.exitCode = 1;
  }
}
