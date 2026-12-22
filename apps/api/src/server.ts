import { createDatabase, createDriveRepository, createUserRepository } from "@cloudvault/db";
import { RedisClient } from "bun";
import { createApi } from "./app";
import { readApiConfig } from "./config";
import { createPasswordService } from "./passwords";
import { createRedisAuthStore } from "./security-store";

async function start() {
  const config = readApiConfig();
  const passwords = await createPasswordService(config.auth.maxPasswordOperations);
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
  const app = createApi(config, {
    users: createUserRepository(database),
    drive: createDriveRepository(database),
    authStore: createRedisAuthStore(redisCommands, config.auth.sessionTtlSeconds),
    passwords,
    checkPostgres: async () => database`SELECT 1 FROM users LIMIT 0`,
    checkRedis: async () => {
      if (await redisCommands.send("PING", []) !== "PONG") throw new Error("Redis did not respond to PING.");
    },
  });

  app.addHook("onClose", async () => {
    redis.close();
    await database.end({ timeout: 5 });
  });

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
    await start();
  } catch (error) {
    console.error(JSON.stringify({
      level: "error",
      event: "api_start_failed",
      message: error instanceof Error ? error.message : "API startup failed.",
    }));
    process.exitCode = 1;
  }
}
