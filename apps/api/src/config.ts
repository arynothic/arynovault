import { isIP } from "node:net";
import { databaseUrl } from "@cloudvault/db";
import { maxUploadObjectBytes } from "@cloudvault/shared";
import { z } from "zod";

function integer(fallback: string, min: number, max: number) {
  return z.string().regex(/^\d+$/).default(fallback).transform(Number).pipe(z.int().min(min).max(max));
}

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_HOST: z.string().min(1).default("127.0.0.1"),
  API_PORT: integer("3001", 1, 65_535),
  API_LOG_LEVEL: z.enum(["silent", "error", "warn", "info", "debug"]).default("info"),
  API_ALLOWED_ORIGINS: z.string().optional(),
  API_TRUSTED_PROXIES: z.string().optional(),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  DEFAULT_STORAGE_QUOTA_BYTES: z.string().regex(/^[1-9]\d{0,18}$/).default("1073741824").transform(BigInt)
    .pipe(z.bigint().max(9223372036854775807n)),
  AUTH_SESSION_TTL_SECONDS: integer("28800", 60, 604_800),
  AUTH_RATE_WINDOW_SECONDS: integer("60", 1, 3_600),
  AUTH_LOGIN_IP_LIMIT: integer("20", 1, 10_000),
  AUTH_LOGIN_EMAIL_LIMIT: integer("5", 1, 10_000),
  AUTH_REGISTER_IP_LIMIT: integer("5", 1, 10_000),
  AUTH_MAX_PASSWORD_OPERATIONS: integer("4", 1, 32),
  UPLOAD_MAX_FILE_BYTES: integer("1073741824", 1, maxUploadObjectBytes),
  UPLOAD_TTL_SECONDS: integer("86400", 60, 604800),
  UPLOAD_PRESIGN_SECONDS: integer("300", 1, 900),
  UPLOAD_MAX_ACTIVE: integer("32", 1, 128),
  UPLOAD_INIT_LIMIT: integer("30", 1, 1000),
  VERSION_READ_URL_SECONDS: integer("60", 1, 300),
});

function origins(values: string, production: boolean): string[] {
  return [...new Set(values.split(",").map((value) => {
    const url = URL.parse(value.trim());
    if (
      !url || !["http:", "https:"].includes(url.protocol) || url.username || url.password
      || url.pathname !== "/" || url.search || url.hash || url.hostname.includes("*")
      || (production && url.protocol !== "https:")
    ) {
      throw new Error("Use exact HTTP origins in API_ALLOWED_ORIGINS or WEB_ORIGIN, with HTTPS in production.");
    }
    return url.origin;
  }))];
}

function trustedProxies(setting: string | undefined): string[] {
  if (!setting?.trim()) return [];
  return setting.split(",").map((entry) => {
    const proxy = entry.trim();
    const [host, prefix, extra] = proxy.split("/");
    const family = isIP(host ?? "");
    if (
      !family || extra !== undefined
      || (prefix !== undefined && (!/^\d+$/.test(prefix) || Number(prefix) < 1 || Number(prefix) > (family === 4 ? 32 : 128)))
    ) {
      throw new Error("Use explicit IP addresses or CIDR ranges in API_TRUSTED_PROXIES.");
    }
    return proxy;
  });
}

export function readApiConfig(input: Record<string, string | undefined> = process.env) {
  const parsed = envSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid API configuration: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}.`);
  }

  const env = parsed.data;
  const production = env.NODE_ENV === "production";
  const redis = URL.parse(env.REDIS_URL);
  if (!redis || !["redis:", "rediss:"].includes(redis.protocol) || !redis.hostname) {
    throw new Error("Set REDIS_URL to a redis:// or rediss:// connection URL.");
  }

  return {
    host: env.API_HOST,
    port: env.API_PORT,
    logLevel: env.API_LOG_LEVEL,
    production,
    origins: origins(env.API_ALLOWED_ORIGINS ?? env.WEB_ORIGIN, production),
    trustedProxies: trustedProxies(env.API_TRUSTED_PROXIES),
    databaseUrl: databaseUrl(env.DATABASE_URL).href,
    redisUrl: redis.href,
    defaultQuotaBytes: env.DEFAULT_STORAGE_QUOTA_BYTES,
    uploads: {
      maxFileBytes: env.UPLOAD_MAX_FILE_BYTES,
      ttlSeconds: env.UPLOAD_TTL_SECONDS,
      presignSeconds: env.UPLOAD_PRESIGN_SECONDS,
      maxActive: env.UPLOAD_MAX_ACTIVE,
      initLimit: env.UPLOAD_INIT_LIMIT,
    },
    versions: { readUrlSeconds: env.VERSION_READ_URL_SECONDS },
    auth: {
      sessionTtlSeconds: env.AUTH_SESSION_TTL_SECONDS,
      rateWindowSeconds: env.AUTH_RATE_WINDOW_SECONDS,
      loginIpLimit: env.AUTH_LOGIN_IP_LIMIT,
      loginEmailLimit: env.AUTH_LOGIN_EMAIL_LIMIT,
      registerIpLimit: env.AUTH_REGISTER_IP_LIMIT,
      maxPasswordOperations: env.AUTH_MAX_PASSWORD_OPERATIONS,
    },
  };
}

export type ApiConfig = ReturnType<typeof readApiConfig>;
