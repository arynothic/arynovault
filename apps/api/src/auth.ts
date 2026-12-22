import type { User, UserRepository } from "@cloudvault/db";
import { loginSchema, registerSchema, type SessionResponse, type SessionUser } from "@cloudvault/shared";
import { parseCookie, stringifySetCookie } from "cookie";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";
import type { ApiConfig } from "./config";
import { ApiError } from "./errors";
import type { PasswordService } from "./passwords";
import { newSessionToken, validSessionToken, type AuthStore } from "./security-store";

export interface AuthDependencies {
  users: UserRepository;
  authStore: AuthStore;
  passwords: PasswordService;
}

function payload<T>(schema: z.ZodType<T>, body: unknown): T {
  const decoded = schema.safeParse(body);
  if (!decoded.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Check the request fields.", decoded.error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    })));
  }
  return decoded.data;
}

function presentUser(user: User): SessionUser {
  return { id: user.id, email: user.email, displayName: user.displayName, createdAt: user.createdAt.toISOString() };
}

export function createSessionGuard(config: ApiConfig, { users, authStore }: Pick<AuthDependencies, "users" | "authStore">) {
  const cookieName = config.production ? "__Host-cloudvault_session" : "cloudvault_session";

  function token(request: FastifyRequest): string | undefined {
    return validSessionToken(parseCookie(request.headers.cookie ?? "")[cookieName]);
  }

  function setCookie(reply: FastifyReply, value: string, age: number) {
    reply.header("Set-Cookie", stringifySetCookie({
      name: cookieName,
      value,
      path: "/",
      httpOnly: true,
      secure: config.production,
      sameSite: "lax",
      maxAge: age,
    }));
  }

  return {
    async login(request: FastifyRequest, reply: FastifyReply, userId: string) {
      const session = newSessionToken();
      await authStore.startSession(session, userId, token(request));
      setCookie(reply, session, config.auth.sessionTtlSeconds);
    },
    async logout(request: FastifyRequest, reply: FastifyReply) {
      const session = token(request);
      if (session) await authStore.revokeSession(session);
      setCookie(reply, "", 0);
    },
    async requireUser(request: FastifyRequest): Promise<User> {
      const session = token(request);
      const id = session ? await authStore.getSession(session) : null;
      const user = id ? await users.findById(id) : undefined;
      if (!user) throw new ApiError(401, "UNAUTHENTICATED", "Sign in to continue.");
      return user;
    },
  };
}

export function registerAuthRoutes(app: FastifyInstance, config: ApiConfig, dependencies: AuthDependencies) {
  const { users, passwords, authStore } = dependencies;
  const auth = createSessionGuard(config, dependencies);
  const { registerIpLimit, loginIpLimit, loginEmailLimit, rateWindowSeconds } = config.auth;

  async function checkRate(reply: FastifyReply, scope: string, subject: string, limit: number) {
    const retryAfter = await authStore.consume(scope, subject, limit, rateWindowSeconds);
    if (retryAfter > 0) {
      reply.header("Retry-After", retryAfter);
      throw new ApiError(429, "RATE_LIMITED", "Too many attempts. Try again after the cooldown.");
    }
  }

  function limitJson(scope: string, limit: number) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      await checkRate(reply, scope, request.ip, limit);
      const mediaType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
      if (mediaType !== "application/json") {
        throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Send the request body as application/json.");
      }
    };
  }

  app.post("/api/v1/auth/register", { onRequest: limitJson("auth:register:ip", registerIpLimit) }, async (request, reply) => {
    const { email, displayName, password } = payload(registerSchema, request.body);
    const passwordHash = await passwords.hash(password);
    const user = await users.create({ email, displayName, passwordHash, quotaBytes: config.defaultQuotaBytes });
    if (!user) throw new ApiError(409, "EMAIL_IN_USE", "An account already uses this email address.");

    return reply.code(201).send({ user: presentUser(user) } satisfies SessionResponse);
  });

  app.post("/api/v1/auth/login", { onRequest: limitJson("auth:login:ip", loginIpLimit) }, async (request, reply) => {
    const { email, password } = payload(loginSchema, request.body);
    await checkRate(reply, "auth:login:email", JSON.stringify([request.ip, email]), loginEmailLimit);

    const user = await users.findByEmail(email);
    const matches = await passwords.verify(password, user?.passwordHash);
    if (!user || !matches) throw new ApiError(401, "INVALID_CREDENTIALS", "The email or password is incorrect.");

    await auth.login(request, reply, user.id);
    return { user: presentUser(user) } satisfies SessionResponse;
  });

  app.post("/api/v1/auth/logout", async (request, reply) => {
    await auth.logout(request, reply);
    return reply.code(204).send();
  });

  app.get("/api/v1/auth/me", async (request) => {
    return { user: presentUser(await auth.requireUser(request)) } satisfies SessionResponse;
  });
}
