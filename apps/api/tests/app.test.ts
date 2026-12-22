import { expect, test } from "bun:test";
import type { User, UserRepository } from "@cloudvault/db";
import type { ErrorResponse, SessionResponse } from "@cloudvault/shared";
import { parseSetCookie } from "cookie";
import { createApi } from "../src/app";
import { readApiConfig } from "../src/config";
import { createPasswordService } from "../src/passwords";
import { createRedisAuthStore, sessionKey, type AuthStore } from "../src/security-store";

const origin = "http://localhost:3000";
const input = { email: "Demo@example.test", displayName: " Demo Member ", password: "local-fixture-passphrase" };

async function fixture(settings: Record<string, string> = {}, redisReady = true, queueStats?: Parameters<typeof createApi>[1]["queueStats"]) {
  const config = readApiConfig({
    DATABASE_URL: "postgres://localhost/cloudvault",
    API_LOG_LEVEL: "silent",
    ...settings,
  });
  const stored = new Map<string, User & { passwordHash: string; quotaBytes: bigint }>();
  const sessions = new Map<string, string>();
  const rate = new Map<string, number>();
  const users: UserRepository = {
    async create(record) {
      if (stored.has(record.email)) return undefined;
      const user = { ...record, id: crypto.randomUUID(), createdAt: new Date() };
      stored.set(record.email, user);
      return user;
    },
    async findByEmail(email) {
      return stored.get(email);
    },
    async findById(id) {
      return [...stored.values()].find((user) => user.id === id);
    },
  };
  const authStore: AuthStore = {
    async startSession(token, id, previous) {
      sessions.set(token, id);
      if (previous) sessions.delete(previous);
    },
    async getSession(token) {
      return sessions.get(token) ?? null;
    },
    async revokeSession(token) {
      sessions.delete(token);
    },
    async consume(scope, subject, limit, window) {
      const key = `${scope}|${subject}`;
      const attempts = (rate.get(key) ?? 0) + 1;
      rate.set(key, attempts);
      return attempts > limit ? window : 0;
    },
  };
  const api = createApi(config, {
    users,
    authStore,
    ...(queueStats ? { queueStats } : {}),
    passwords: await createPasswordService(config.auth.maxPasswordOperations),
    checkPostgres: async () => true,
    checkRedis: async () => {
      if (!redisReady) throw new Error("fixture connection failure");
    },
  });
  return { api, stored };
}

test("queue statistics require a session and normalize broker failures", async () => {
  const counts = { waiting: 1, active: 0, completed: 2, failed: 1, delayed: 0 };
  let calls = 0;
  const { api } = await fixture({}, true, async () => {
    if (++calls > 1) throw new Error("Fixture broker failed.");
    return { fileProcessing: counts, maintenance: counts };
  });
  try {
    const path = "/api/v1/jobs/stats";
    expect((await api.inject({ url: path })).statusCode).toBe(401);
    expect(calls).toBe(0);
    const headers = { origin };
    await api.inject({ method: "POST", url: "/api/v1/auth/register", headers, payload: input });
    const login = await api.inject({
      method: "POST", url: "/api/v1/auth/login", headers, payload: { email: input.email, password: input.password },
    });
    const cookie = parseSetCookie(login.headers["set-cookie"] as string);
    const request = { url: path, headers: { cookie: `${cookie.name}=${cookie.value}` } };
    const stats = await api.inject(request);
    expect(stats.statusCode).toBe(200);
    expect(stats.json()).toEqual({ queues: { fileProcessing: counts, maintenance: counts } });
    const denied = await api.inject(request);
    expect(denied.statusCode).toBe(503);
    expect(denied.json<ErrorResponse>().error.code).toBe("DEPENDENCY_UNAVAILABLE");
  } finally {
    await api.close();
  }
});

test("registration, login rotation, current user and logout compose safely", async () => {
  const productionOrigin = "https://cloudvault.example.test";
  const { api, stored } = await fixture({ NODE_ENV: "production", WEB_ORIGIN: productionOrigin });
  const headers = { origin: productionOrigin };

  try {
    const registration = await api.inject({ method: "POST", url: "/api/v1/auth/register", headers, payload: input });
    expect(registration.statusCode).toBe(201);
    const user = registration.json<SessionResponse>().user;
    expect(user).toEqual({
      id: expect.any(String),
      email: "demo@example.test",
      displayName: "Demo Member",
      createdAt: expect.any(String),
    });
    expect(registration.headers["set-cookie"]).toBeUndefined();
    expect(stored.get(user.email)?.passwordHash).toStartWith("$argon2id$");
    expect(stored.get(user.email)?.quotaBytes).toBe(1073741824n);

    const duplicate = await api.inject({ method: "POST", url: "/api/v1/auth/register", headers, payload: input });
    expect(duplicate.statusCode).toBe(409);

    const wrong = await api.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers,
      payload: { email: user.email, password: "bad-password" },
    });
    const unknown = await api.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers,
      payload: { email: "missing@example.test", password: "bad-password" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json<ErrorResponse>().error).toMatchObject({
      code: "INVALID_CREDENTIALS",
      message: wrong.json<ErrorResponse>().error.message,
    });

    const firstLogin = await api.inject({
      method: "POST", url: "/api/v1/auth/login", headers, payload: { email: input.email, password: input.password },
    });
    expect(firstLogin.statusCode).toBe(200);
    const first = parseSetCookie(firstLogin.headers["set-cookie"] as string);
    expect(first).toMatchObject({ name: "__Host-cloudvault_session", secure: true, httpOnly: true, sameSite: "lax", path: "/", maxAge: 28800 });
    expect(first.domain).toBeUndefined();
    expect(firstLogin.headers["cache-control"]).toBe("no-store");
    expect(firstLogin.headers["strict-transport-security"]).toBe("max-age=31536000");

    const originalCookie = `${first.name}=${first.value}`;
    const secondLogin = await api.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { ...headers, cookie: originalCookie },
      payload: { email: input.email, password: input.password },
    });
    expect(secondLogin.statusCode).toBe(200);
    const second = parseSetCookie(secondLogin.headers["set-cookie"] as string);
    expect(second.value).not.toBe(first.value);
    const currentCookie = `${second.name}=${second.value}`;

    const stale = await api.inject({ url: "/api/v1/auth/me", headers: { cookie: originalCookie } });
    expect(stale.statusCode).toBe(401);
    const me = await api.inject({ url: "/api/v1/auth/me", headers: { cookie: currentCookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json<SessionResponse>().user).toEqual(user);

    const logout = await api.inject({ method: "POST", url: "/api/v1/auth/logout", headers: { ...headers, cookie: currentCookie } });
    expect(logout.statusCode).toBe(204);
    expect(parseSetCookie(logout.headers["set-cookie"] as string).maxAge).toBe(0);
    const afterLogout = await api.inject({ url: "/api/v1/auth/me", headers: { cookie: currentCookie } });
    expect(afterLogout.statusCode).toBe(401);
  } finally {
    await api.close();
  }
});

test("origin rules, input bounds, and errors apply before account creation", async () => {
  const { api, stored } = await fixture({ AUTH_REGISTER_IP_LIMIT: "20" });

  try {
    const goodOptions = await api.inject({
      method: "OPTIONS", url: "/api/v1/auth/register",
      headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
    });
    expect(goodOptions.statusCode).toBe(204);
    expect(goodOptions.headers["access-control-allow-origin"]).toBe(origin);
    expect(goodOptions.headers["access-control-allow-credentials"]).toBe("true");

    for (const headers of [{}, { origin: "http://localhost:3000.example.test" }]) {
      const denied = await api.inject({ method: "POST", url: "/api/v1/auth/register", headers, payload: input });
      expect(denied.statusCode).toBe(403);
      expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
      expect(denied.json<ErrorResponse>().error.code).toBe("ORIGIN_NOT_ALLOWED");
    }

    const invalid = await api.inject({
      method: "POST", url: "/api/v1/auth/register", headers: { origin }, payload: { ...input, password: "short" },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json<ErrorResponse>().error).toMatchObject({
      code: "VALIDATION_ERROR", issues: [{ path: "password" }], requestId: invalid.headers["x-request-id"],
    });
    expect(invalid.headers["access-control-allow-origin"]).toBe(origin);

    const wrongType = await api.inject({
      method: "POST", url: "/api/v1/auth/register", headers: { origin, "content-type": "text/plain" }, payload: "text",
    });
    expect(wrongType.statusCode).toBe(415);
    const invalidJson = await api.inject({
      method: "POST", url: "/api/v1/auth/register", headers: { origin, "content-type": "application/json" }, payload: "{",
    });
    expect(invalidJson.statusCode).toBe(400);
    const tooLarge = await api.inject({
      method: "POST", url: "/api/v1/auth/register", headers: { origin }, payload: { ...input, displayName: "a".repeat(20_000) },
    });
    expect(tooLarge.statusCode).toBe(413);
    expect(stored.size).toBe(0);
  } finally {
    await api.close();
  }
});

test("auth rate limits use the connection address unless a proxy is trusted", async () => {
  const { api } = await fixture({ AUTH_LOGIN_IP_LIMIT: "1" });
  const route = { method: "POST", url: "/api/v1/auth/login", payload: { email: input.email, password: input.password } } as const;

  try {
    const first = await api.inject({ ...route, headers: { origin }, remoteAddress: "192.0.2.10" });
    expect(first.statusCode).toBe(401);
    const limited = await api.inject({
      ...route, headers: { origin, "x-forwarded-for": "192.0.2.11" }, remoteAddress: "192.0.2.10",
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBe("60");
    expect(limited.json<ErrorResponse>().error.code).toBe("RATE_LIMITED");

    const differentConnection = await api.inject({ ...route, headers: { origin }, remoteAddress: "192.0.2.11" });
    expect(differentConnection.statusCode).toBe(401);
  } finally {
    await api.close();
  }
});

test("readiness depends on PostgreSQL and Redis and liveness stays independent", async () => {
  const { api } = await fixture({}, false);
  try {
    expect((await api.inject({ url: "/health" })).json()).toEqual({ status: "ok" });
    const readiness = await api.inject({ url: "/ready" });
    expect(readiness.statusCode).toBe(503);
    expect(readiness.json<ErrorResponse>().error).toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
    expect(readiness.body).not.toContain("fixture connection failure");

    const notFound = await api.inject({ url: "/missing" });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json<ErrorResponse>().error.code).toBe("NOT_FOUND");
  } finally {
    await api.close();
  }
});

test("production configuration requires explicit HTTPS origins and trust boundaries", () => {
  const env = { NODE_ENV: "production", DATABASE_URL: "postgres://localhost/cloudvault" };
  expect(() => readApiConfig(env)).toThrow("HTTPS");
  expect(() => readApiConfig({ ...env, WEB_ORIGIN: "https://cloudvault.example.test", API_TRUSTED_PROXIES: "true" }))
    .toThrow("CIDR");
  expect(() => readApiConfig({ ...env, DATABASE_URL: "not-a-db-url-with-secret-fixture" })).not.toThrow("secret-fixture");
  expect(readApiConfig({
    ...env,
    WEB_ORIGIN: "https://cloudvault.example.test",
    API_ALLOWED_ORIGINS: "https://cloudvault.example.test,https://team.example.test",
    API_TRUSTED_PROXIES: "172.20.0.4,2001:db8::1/128",
  })).toMatchObject({
    origins: ["https://cloudvault.example.test", "https://team.example.test"],
    trustedProxies: ["172.20.0.4", "2001:db8::1/128"],
  });
});

test("Redis failures reject security operations and keys omit the raw session credential", async () => {
  const token = "unit-session-fixture";
  const store = createRedisAuthStore({
    async send() { throw new Error("fixture Redis failure"); },
  }, 60);
  expect(sessionKey(token)).not.toContain(token);
  await expect(store.getSession(token)).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  await expect(store.consume("auth:login:ip", "192.0.2.10", 1, 60))
    .rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
});
