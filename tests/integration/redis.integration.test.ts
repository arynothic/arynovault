import { RedisClient } from "bun";
import { expect, test } from "bun:test";

test.skipIf(process.env.CLOUDVAULT_INTEGRATION !== "1")("Redis serves session and queue primitives", async () => {
  const redis = new RedisClient(process.env.REDIS_URL ?? "redis://localhost:6379");
  const key = `cloudvault:test:${crypto.randomUUID()}`;
  try {
    expect(await redis.send("PING", [])).toBe("PONG");
    expect(await redis.send("SET", [key, "ready", "EX", "10", "NX"])).toBe("OK");
    expect(await redis.get(key)).toBe("ready");
  } finally {
    redis.close();
  }
});
