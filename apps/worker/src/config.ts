import { databaseUrl } from "@cloudvault/db";
import { z } from "zod";

function integer(fallback: string, min: number, max: number) {
  return z.string().regex(/^\d+$/).default(fallback).transform(Number).pipe(z.int().min(min).max(max));
}

const environment = z.object({
  DATABASE_URL: z.string(),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).default("redis://localhost:6379"),
  WORKER_CONCURRENCY: integer("2", 1, 8),
  WORKER_BATCH_SIZE: integer("40", 1, 200),
  TRASH_RETENTION_DAYS: integer("30", 1, 3650),
  VERSION_PRUNE_DAYS: integer("0", 0, 3650),
  VERSION_KEEP_LATEST: integer("5", 1, 1000),
  VERSION_PRUNE_DRY_RUN: z.enum(["true", "false"]).default("true").transform((value) => value === "true"),
});

export function readWorkerConfig(source: Record<string, string | undefined> = process.env) {
  const parsed = environment.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid worker settings: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`);
  }
  const env = parsed.data;
  return {
    databaseUrl: databaseUrl(env.DATABASE_URL).href, redisUrl: env.REDIS_URL, concurrency: env.WORKER_CONCURRENCY,
    batchSize: env.WORKER_BATCH_SIZE, trashDays: env.TRASH_RETENTION_DAYS, pruneDays: env.VERSION_PRUNE_DAYS,
    keepVersions: env.VERSION_KEEP_LATEST, pruneDryRun: env.VERSION_PRUNE_DRY_RUN,
  };
}
