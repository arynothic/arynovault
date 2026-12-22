import { eTagSchema, maxUploadPartBytes, maxUploadParts, type UploadedPart } from "@cloudvault/shared";
import { z } from "zod";
import { withDependencyDeadline } from "./errors";

const snapshot = z.array(z.object({
  partNumber: z.int().min(1).max(maxUploadParts),
  etag: eTagSchema,
  size: z.int().min(1).max(maxUploadPartBytes),
})).max(maxUploadParts);

export interface UploadProgress {
  read(id: string): Promise<UploadedPart[] | null>;
  write(id: string, parts: UploadedPart[], expiresAt: Date): Promise<void>;
  clear(id: string): Promise<void>;
}

export function createUploadProgress(redis: { send(command: string, args: string[]): Promise<unknown> }): UploadProgress {
  const key = (id: string) => `cloudvault:upload:progress:${id}`;

  return {
    async read(id) {
      try {
        const value = await withDependencyDeadline(redis.send("GET", [key(id)]), 500);
        if (typeof value !== "string") return null;
        const decoded = snapshot.safeParse(JSON.parse(value));
        return decoded.success ? decoded.data : null;
      } catch {
        return null;
      }
    },
    async write(id, parts, expiresAt) {
      const seconds = Math.min(600, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
      if (seconds < 1) return;
      try {
        await withDependencyDeadline(redis.send("SET", [key(id), JSON.stringify(parts), "EX", String(seconds)]), 500);
      } catch {
        // Durable part state is already in PostgreSQL.
      }
    },
    async clear(id) {
      try {
        await withDependencyDeadline(redis.send("DEL", [key(id)]), 500);
      } catch {
        // Terminal states ignore cached part snapshots.
      }
    },
  };
}
