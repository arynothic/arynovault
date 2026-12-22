import { createHash, randomBytes } from "node:crypto";
import { dependencyUnavailable, withDependencyDeadline } from "./errors";

export interface AuthStore {
  startSession(token: string, userId: string, previousToken: string | undefined): Promise<void>;
  getSession(token: string): Promise<string | null>;
  revokeSession(token: string): Promise<void>;
  consume(scope: string, subject: string, limit: number, windowSeconds: number): Promise<number>;
}

interface RedisCommands {
  send(command: string, args: string[]): Promise<unknown>;
}

const startSessionScript = `
local created = redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2], 'NX')
if not created then return 0 end
if KEYS[2] then redis.call('DEL', KEYS[2]) end
return 1
`;

const consumeScript = `
local count = redis.call('INCR', KEYS[1])
local remaining = redis.call('PTTL', KEYS[1])
if remaining < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  remaining = tonumber(ARGV[2])
end
if count <= tonumber(ARGV[1]) then return 0 end
return math.max(1, remaining)
`;

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function validSessionToken(token: string | undefined): string | undefined {
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined;
}

export function sessionKey(token: string): string {
  return `cloudvault:session:${digest(token)}`;
}

export function createRedisAuthStore(redis: RedisCommands, ttlSeconds: number): AuthStore {
  async function send(command: string, args: string[]): Promise<unknown> {
    try {
      return await withDependencyDeadline(redis.send(command, args));
    } catch {
      throw dependencyUnavailable();
    }
  }

  return {
    // A login creates the new session and invalidates the browser's prior session atomically.
    async startSession(token, userId, previousToken) {
      const keys = previousToken ? [sessionKey(token), sessionKey(previousToken)] : [sessionKey(token)];
      const created = await send("EVAL", [startSessionScript, String(keys.length), ...keys, userId, String(ttlSeconds)]);
      if (created !== 1) throw dependencyUnavailable();
    },
    async getSession(token) {
      const id = await send("GET", [sessionKey(token)]);
      if (id !== null && typeof id !== "string") throw dependencyUnavailable();
      return id;
    },
    async revokeSession(token) {
      await send("DEL", [sessionKey(token)]);
    },
    // Keep increment and expiration in the same Redis operation across API replicas.
    async consume(scope, subject, limit, windowSeconds) {
      const key = `cloudvault:rate:${scope}:${digest(subject)}`;
      const wait = await send("EVAL", [consumeScript, "1", key, String(limit), String(windowSeconds * 1000)]);
      if (typeof wait !== "number") throw dependencyUnavailable();
      return wait === 0 ? 0 : Math.max(1, Math.ceil(wait / 1000));
    },
  };
}
