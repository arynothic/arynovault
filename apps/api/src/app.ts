import type { DriveRepository, QuotaRepository } from "@cloudvault/db";
import type { createQueues } from "@cloudvault/jobs";
import cors from "@fastify/cors";
import Fastify, { LogController } from "fastify";
import { createSessionGuard, registerAuthRoutes, type AuthDependencies } from "./auth";
import type { ApiConfig } from "./config";
import { registerDriveRoutes } from "./drive";
import { registerShareRoutes } from "./share-routes";
import type { ShareService } from "./share-service";
import { registerUploadRoutes } from "./upload-routes";
import type { UploadService } from "./upload-service";
import { ApiError, dependencyUnavailable, sendError, withDependencyDeadline } from "./errors";

import { registerVersionRoutes } from "./version-routes";
import type { VersionService } from "./version-service";

interface ApiDependencies extends AuthDependencies {
  drive?: DriveRepository;
  uploads?: UploadService;
  versions?: VersionService;
  shares?: ShareService;
  quota?: QuotaRepository;
  queueStats?: ReturnType<typeof createQueues>["stats"];
  checkPostgres(): Promise<unknown>;
  checkRedis(): Promise<unknown>;
}

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

export function createApi(config: ApiConfig, dependencies: ApiDependencies) {
  const app = Fastify({
    bodyLimit: 16 * 1024,
    logger: config.logLevel === "silent" ? false : { level: config.logLevel },
    logController: new LogController({ disableRequestLogging: true, requestIdLogLabel: "requestId" }),
    requestIdHeader: false,
    genReqId: () => crypto.randomUUID(),
    trustProxy: config.trustedProxies.length ? config.trustedProxies : false,
  });

  app.setErrorHandler(sendError);
  app.setNotFoundHandler((request, reply) => {
    return sendError(new ApiError(404, "NOT_FOUND", "This API route does not exist."), request, reply);
  });

  const allowedOrigins = new Set(config.origins);
  app.addHook("onRequest", async (request, reply) => {
    reply.headers({
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "X-Request-Id": request.id,
    });
    if (config.production) reply.header("Strict-Transport-Security", "max-age=31536000");

    const origin = request.headers.origin;
    if (origin === undefined ? !safeMethods.has(request.method) : !allowedOrigins.has(origin)) {
      throw new ApiError(403, "ORIGIN_NOT_ALLOWED", "Send the request from an allowed origin.");
    }
  });

  app.addHook("onResponse", async (request, reply) => {
    request.log.info({
      method: request.method,
      route: request.routeOptions.url,
      status: reply.statusCode,
      durationMs: Math.round(reply.elapsedTime),
    }, "request completed");
  });

  app.register(cors, {
    origin: config.origins,
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type"],
    exposedHeaders: ["Retry-After", "X-Request-Id"],
    maxAge: 600,
  });

  app.get("/health", async () => ({ status: "ok" }));
  app.get("/ready", async (request) => {
    const [postgres, redis] = await Promise.allSettled([
      withDependencyDeadline(Promise.resolve().then(() => dependencies.checkPostgres())),
      withDependencyDeadline(Promise.resolve().then(() => dependencies.checkRedis())),
    ]);
    if (postgres.status === "rejected" || redis.status === "rejected") {
      request.log.warn({
        postgresReady: postgres.status === "fulfilled",
        redisReady: redis.status === "fulfilled",
      }, "readiness check failed");
      throw dependencyUnavailable();
    }
    return { status: "ready" };
  });

  registerAuthRoutes(app, config, dependencies);
  const session = createSessionGuard(config, dependencies);
  if (dependencies.drive) registerDriveRoutes(app, dependencies.drive, session.requireUser);
  if (dependencies.uploads) registerUploadRoutes(app, dependencies.uploads, session.requireUser, dependencies.authStore, config.uploads.initLimit);
  if (dependencies.versions) registerVersionRoutes(app, dependencies.versions, session.requireUser);
  if (dependencies.shares) {
    registerShareRoutes(app, dependencies.shares, session.requireUser, session.currentUser, dependencies.authStore);
  }
  const quota = dependencies.quota;
  if (quota) app.get("/api/v1/quota", async (request) => quota.get((await session.requireUser(request)).id));
  const queueStats = dependencies.queueStats;
  if (queueStats) app.get("/api/v1/jobs/stats", async (request) => {
    await session.requireUser(request);
    try {
      return { queues: await withDependencyDeadline(queueStats()) };
    } catch {
      throw dependencyUnavailable();
    }
  });
  return app;
}
