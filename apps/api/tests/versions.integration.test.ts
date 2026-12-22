import { createHash } from "node:crypto";
import {
  createDatabase, createUploadRepository, createVersionRepository, databaseUrl, type Database,
} from "@cloudvault/db";
import { textPreviewMaxBytes } from "@cloudvault/shared";
import { createMultipartStorage, createStorageClients, createVersionStorage, readStorageConfig, type VersionStorage } from "@cloudvault/storage";
import { RedisClient } from "bun";
import { expect, test } from "bun:test";
import { migrate } from "../../../packages/db/src/migrate";
import { createRedisAuthStore } from "../src/security-store";
import { createUploadProgress } from "../src/upload-progress";
import { createUploadService } from "../src/upload-service";
import { createVersionService } from "../src/version-service";
import { verifySharing } from "./sharing-scenarios";
import type { UploadFixture } from "./uploads.integration.test";

export interface VersionFixture extends UploadFixture {
  versions: VersionStorage;
  readRange(url: string, range: string): Promise<{ status: number; size: number }>;
}

export async function verifyVersionLifecycle(database: Database, fixture: VersionFixture) {
  const owner = crypto.randomUUID();
  const visitor = crypto.randomUUID();
  await database`
    INSERT INTO users (id, email, display_name, password_hash, quota_bytes) VALUES
      (${owner}, ${`${owner}@example.test`}, 'Owner', 'fixture', 2000000),
      (${visitor}, ${`${visitor}@example.test`}, 'Visitor', 'fixture', 2000000)
  `;

  const uploads = createUploadRepository(database);
  const restores = createUploadRepository(database, "restore");
  const repository = createVersionRepository(database);
  const settings = { maxFileBytes: 2_000_000, ttlSeconds: 600, presignSeconds: 60, maxActive: 12, readUrlSeconds: 60 };
  const uploader = createUploadService(uploads, fixture.storage, fixture.progress, settings);
  const service = (storage = fixture.versions, multipart = fixture.storage) => createVersionService({
    database, versions: repository, restores, storage, multipart, progress: fixture.progress, settings,
  });
  const firstBytes = new Uint8Array(textPreviewMaxBytes + 16).fill(65);
  const secondBytes = new TextEncoder().encode("A different version.");
  const upload = async (bytes: Uint8Array<ArrayBuffer>, fileId?: string) => {
    const session = await uploader.init(owner, {
      requestId: crypto.randomUUID(), name: "Résumé.txt", size: bytes.length, mimeType: "text/plain", parentId: null,
      sha256: createHash("sha256").update(bytes).digest("hex"), ...(fileId === undefined ? {} : { fileId }),
    });
    const signed = await uploader.presign(owner, session.id, 1);
    const etag = await fixture.transfer(signed.url, bytes);
    await uploader.acknowledge(owner, session.id, 1, { etag, size: bytes.length });
    return uploader.complete(owner, session.id);
  };

  const v1 = await upload(firstBytes);
  const v2 = await upload(secondBytes, v1.fileId);
  const v1Key = (await repository.get(owner, v1.fileId, v1.versionId)).version.objectKey;
  const v2Key = (await repository.get(owner, v2.fileId, v2.versionId)).version.objectKey;
  const firstHash = await fixture.digest(v1Key);
  const secondHash = await fixture.digest(v2Key);

  const history = await service().list(owner, v1.fileId, { limit: 1 });
  expect(history.currentVersionId).toBe(v2.versionId);
  expect(history.currentBytes).toBe(String(secondBytes.length));
  expect(history.historyBytes).toBe(String(firstBytes.length));
  expect(history.items.map((version) => version.versionNumber)).toEqual([2]);
  expect(history.items[0]?.processingStatus).toBe("pending");
  expect((await service().list(owner, v1.fileId, { limit: 1, before: history.nextBefore ?? 0 })).items.map((version) => version.id))
    .toEqual([v1.versionId]);
  await expect(service().list(visitor, v1.fileId, { limit: 10 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(service().download(visitor, v1.fileId, v1.versionId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(service().preview(visitor, v1.fileId, v1.versionId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(service().delete(owner, v1.fileId, v2.versionId)).rejects.toMatchObject({ code: "VERSION_CURRENT" });

  const preview = await service().preview(owner, v1.fileId, v1.versionId);
  expect(preview).toMatchObject({
    kind: "text", truncated: true, version: { id: v1.versionId }, access: { headers: { Range: `bytes=0-${textPreviewMaxBytes - 1}` } },
  });
  const link = await service().download(owner, v1.fileId, v1.versionId);
  expect(await fixture.readRange(link.url, "bytes=0-3")).toEqual({ status: 206, size: 4 });
  expect((await service().download(owner, v1.fileId)).version.id).toBe(v2.versionId);

  const requestId = crypto.randomUUID();
  const uncertain = service({
    ...fixture.versions,
    async copy(...args) {
      await fixture.versions.copy(...args);
      throw new Error("Fixture lost the copy response.");
    },
  }, { ...fixture.storage, async head() { throw new Error("Fixture lost the following HEAD response."); } });
  await expect(uncertain.restore(owner, v1.fileId, v1.versionId, requestId)).rejects.toMatchObject({ code: "UPLOAD_STORAGE_ERROR" });
  await expect(service().delete(owner, v1.fileId, v1.versionId)).rejects.toMatchObject({ code: "VERSION_IN_USE" });
  const pending = await restores.findRequest(owner, requestId);
  if (!pending) throw new Error("The restore reservation was not retained.");
  await expect(uploader.presign(owner, pending.id, 1)).rejects.toMatchObject({ code: "NOT_FOUND" });

  const restored = await service().restore(owner, v1.fileId, v1.versionId, requestId);
  expect(restored.state).toBe("completed");
  if (restored.state !== "completed") throw new Error("Expected a completed restore.");
  expect(restored.result).toMatchObject({ fileId: v1.fileId, versionNumber: 3 });
  expect(await service().restore(owner, v1.fileId, v1.versionId, requestId)).toEqual(restored);
  const v3 = await repository.get(owner, v1.fileId, restored.result.versionId);
  expect(v3.version).toMatchObject({ current: true, restoredFromVersionId: v1.versionId });
  expect(v3.version.objectKey).not.toBe(v1Key);
  expect(await fixture.digest(v3.version.objectKey)).toBe(firstHash);
  expect(await fixture.digest(v1Key)).toBe(firstHash);
  expect(await fixture.digest(v2Key)).toBe(secondHash);
  expect((await service().list(owner, v1.fileId, { limit: 10 })).items.map((version) => version.versionNumber)).toEqual([3, 2, 1]);

  const failedDelete = service(fixture.versions, { ...fixture.storage, async deleteUnpublished() { throw new Error("Fixture storage failure."); } });
  expect(await failedDelete.delete(owner, v1.fileId, v2.versionId)).toBe(false);
  await expect(service().download(owner, v1.fileId, v2.versionId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await service().maintain()).purged).toBe(1);
  expect(await fixture.storage.head(v2Key)).toBeNull();
  expect(await service().delete(owner, v1.fileId, v2.versionId)).toBe(true);
  expect(await fixture.digest(v1Key)).toBe(firstHash);

  const [balance] = await database<{ used: bigint; reserved: bigint }[]>`
    SELECT used_bytes AS used, reserved_bytes AS reserved FROM users WHERE id = ${owner}
  `;
  expect(balance).toEqual({ used: BigInt(firstBytes.length * 2), reserved: 0n });
}

test.skipIf(process.env.CLOUDVAULT_INTEGRATION !== "1")("versions, access controls, share links and quota work with real PostgreSQL, Redis and MinIO", async () => {
  const connection = databaseUrl(process.env.DATABASE_URL);
  const schema = `cloudvault_versions_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = createDatabase(connection.href);
  connection.searchParams.set("search_path", schema);
  const database = createDatabase(connection.href);
  const redis = new RedisClient(process.env.REDIS_URL ?? "redis://localhost:6379", { connectionTimeout: 2000, maxRetries: 1 });
  const clients = createStorageClients(readStorageConfig());
  const storage = createMultipartStorage(clients);
  const versions = createVersionStorage(clients);
  const progress = createUploadProgress(redis);

  try {
    await admin`CREATE SCHEMA ${admin(schema)}`;
    await migrate(database);
    const fixture: VersionFixture = {
      storage, versions, progress,
      async transfer(url, bytes) {
        const response = await fetch(url, { method: "PUT", body: bytes });
        const etag = response.headers.get("ETag");
        if (!response.ok || !etag) throw new Error(`MinIO PUT failed with HTTP ${response.status}.`);
        return etag;
      },
      async digest(key) {
        const url = await versions.signRead({ key, contentType: "application/octet-stream", disposition: "attachment", expiresIn: 60 });
        const response = await fetch(url);
        if (!response.ok || !response.body) throw new Error(`MinIO GET failed with HTTP ${response.status}.`);
        const hash = createHash("sha256");
        for await (const bytes of response.body) hash.update(bytes);
        return hash.digest("hex");
      },
      async readRange(url, range) {
        const response = await fetch(url, { headers: { Range: range } });
        return { status: response.status, size: (await response.arrayBuffer()).byteLength };
      },
    };
    await verifyVersionLifecycle(database, fixture);
    await verifySharing(database, fixture, createRedisAuthStore(redis, 60));
  } finally {
    try {
      const rows = await database<{ id: string; key: string }[]>`SELECT id, object_key AS key FROM upload_sessions`;
      for (const { id, key } of rows) {
        await progress.clear(id);
        for (const multipartId of await storage.findMultipart(key)) await storage.abort(key, multipartId);
        const object = await storage.head(key);
        if (object) await storage.deleteUnpublished(key, object.providerVersionId);
      }
    } finally {
      redis.close();
      clients.client.destroy();
      if (clients.presigningClient !== clients.client) clients.presigningClient.destroy();
      await database.end();
      try {
        await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`;
      } finally {
        await admin.end();
      }
    }
  }
}, 45_000);
