import { expect, test } from "bun:test";
import { createDatabase, createUserRepository, databaseUrl } from "@cloudvault/db";
import { RedisClient } from "bun";
import { parseSetCookie } from "cookie";
import { migrate } from "../../../packages/db/src/migrate";
import { createApi } from "../src/app";
import { readApiConfig } from "../src/config";
import { createPasswordService } from "../src/passwords";
import { createRedisAuthStore, sessionKey } from "../src/security-store";

test.skipIf(process.env.CLOUDVAULT_INTEGRATION !== "1")("auth persists real PostgreSQL accounts and uses Redis TTLs and rate limits", async () => {
  const connection = databaseUrl(process.env.DATABASE_URL);
  const schema = `cloudvault_auth_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = createDatabase(connection.href);
  connection.searchParams.set("search_path", schema);
  const database = createDatabase(connection.href);
  const redis = new RedisClient(process.env.REDIS_URL ?? "redis://localhost:6379", { connectionTimeout: 2000, maxRetries: 1 });
  const config = readApiConfig({
    DATABASE_URL: connection.href,
    API_LOG_LEVEL: "silent",
    AUTH_LOGIN_EMAIL_LIMIT: "3",
  });
  const api = createApi(config, {
    users: createUserRepository(database),
    authStore: createRedisAuthStore(redis, config.auth.sessionTtlSeconds),
    passwords: await createPasswordService(4),
    checkPostgres: async () => database`SELECT 1 FROM users LIMIT 0`,
    checkRedis: async () => redis.send("PING", []),
  });
  const activeKeys = new Set<string>();
  const address = crypto.randomUUID().replaceAll("-", "");
  const remoteAddress = `fd00:${address.slice(0, 4)}:${address.slice(4, 8)}:${address.slice(8, 12)}::1`;
  const headers = { origin: "http://localhost:3000" };
  const credentials = { email: "integration@example.test", password: "local-integration-passphrase" };

  try {
    await admin`CREATE SCHEMA ${admin(schema)}`;
    await migrate(database);
    expect((await api.inject({ url: "/ready" })).statusCode).toBe(200);

    const register = () => api.inject({
      method: "POST", url: "/api/v1/auth/register", remoteAddress, headers, payload: { ...credentials, displayName: "Integration" },
    });
    const created = await Promise.all([register(), register()]);
    expect(created.map((result) => result.statusCode).sort()).toEqual([201, 409]);

    const login = async (cookie?: string) => {
      const response = await api.inject({
        method: "POST", url: "/api/v1/auth/login", remoteAddress,
        headers: { ...headers, ...(cookie ? { cookie } : {}) },
        payload: credentials,
      });
      expect(response.statusCode).toBe(200);
      const session = parseSetCookie(response.headers["set-cookie"] as string);
      if (!session.value) throw new Error("Missing integration session cookie.");
      const key = sessionKey(session.value);
      activeKeys.add(key);
      return { cookie: `${session.name}=${session.value}`, key };
    };

    const first = await login();
    expect(Number(await redis.send("TTL", [first.key]))).toBeGreaterThan(0);
    const rotated = await login(first.cookie);
    expect(await redis.get(first.key)).toBeNull();
    expect((await api.inject({ url: "/api/v1/auth/me", headers: { cookie: rotated.cookie } })).statusCode).toBe(200);

    await redis.send("PEXPIRE", [rotated.key, "1"]);
    await Bun.sleep(15);
    expect((await api.inject({ url: "/api/v1/auth/me", headers: { cookie: rotated.cookie } })).statusCode).toBe(401);

    const third = await login();
    const logout = await api.inject({
      method: "POST", url: "/api/v1/auth/logout", headers: { ...headers, cookie: third.cookie },
    });
    expect(logout.statusCode).toBe(204);
    expect(await redis.get(third.key)).toBeNull();

    const limited = await api.inject({ method: "POST", url: "/api/v1/auth/login", remoteAddress, headers, payload: credentials });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
  } finally {
    try {
      if (activeKeys.size) await redis.send("DEL", [...activeKeys]);
    } finally {
      redis.close();
      await api.close();
      await database.end();
      try {
        await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`;
      } finally {
        await admin.end();
      }
    }
  }
}, 20_000);
