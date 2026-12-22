import { createHash } from "node:crypto";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { createDatabase, createUploadRepository, databaseUrl, type Database } from "@cloudvault/db";
import type { UploadInitInput } from "@cloudvault/shared";
import { createMultipartStorage, createStorageClients, readStorageConfig, type MultipartStorage } from "@cloudvault/storage";
import { RedisClient } from "bun";
import { expect, test } from "bun:test";
import { migrate } from "../../../packages/db/src/migrate";
import { createUploadProgress, type UploadProgress } from "../src/upload-progress";
import { createUploadService } from "../src/upload-service";

const MiB = 1024 ** 2;
export interface UploadFixture {
  storage: MultipartStorage;
  progress: UploadProgress;
  transfer(url: string, bytes: Uint8Array<ArrayBuffer>): Promise<string>;
  digest(key: string): Promise<string>;
}

export async function verifyUploadLifecycle(database: Database, fixture: UploadFixture) {
  const repository = createUploadRepository(database);
  const settings = { maxFileBytes: 64 * MiB, ttlSeconds: 600, presignSeconds: 60, maxActive: 10 };
  const service = (storage = fixture.storage) => createUploadService(repository, storage, fixture.progress, settings);
  const owner = crypto.randomUUID();
  const other = crypto.randomUUID();
  const request = (name: string, size: number): UploadInitInput => ({
    name, size, mimeType: "application/octet-stream", parentId: null, requestId: crypto.randomUUID(),
  });

  await database`
    INSERT INTO users (id, email, display_name, password_hash, quota_bytes) VALUES
      (${owner}, ${`${owner}@example.test`}, 'Uploader', 'fixture', ${16 * MiB}),
      (${other}, ${`${other}@example.test`}, 'Other', 'fixture', ${16 * MiB})
  `;
  const left = new Uint8Array(8 * MiB).fill(27);
  const right = new Uint8Array(MiB).fill(98);
  const sha256 = createHash("sha256").update(left).update(right).digest("hex");
  const input = { ...request("Resume.bin", left.length + right.length), sha256 };
  const competing = await Promise.allSettled([
    service().init(owner, input),
    service().init(owner, { ...input, requestId: crypto.randomUUID() }),
  ]);
  const accepted = competing.find((entry) => entry.status === "fulfilled");
  expect(competing.find((entry) => entry.status === "rejected")).toMatchObject({ reason: { code: "QUOTA_EXCEEDED" } });
  if (!accepted) throw new Error("One reservation should succeed.");
  const { id, partCount } = accepted.value;
  expect(partCount).toBe(2);

  const balances = async () => {
    const [row] = await database<{ used: bigint; reserved: bigint }[]>`
      SELECT used_bytes AS used, reserved_bytes AS reserved FROM users WHERE id = ${owner}
    `;
    return row;
  };
  expect(await balances()).toEqual({ used: 0n, reserved: BigInt(9 * MiB) });
  await expect(service().status(other, id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(service().presign(other, id, 1)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(service().complete(other, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(service().abort(other, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(service().presign(owner, id, 3)).rejects.toMatchObject({ code: "INVALID_UPLOAD_PART" });
  await expect(service().complete(owner, id)).rejects.toMatchObject({ code: "UPLOAD_PARTS_INCOMPLETE" });

  const durable = await repository.get(owner, id);
  const retry = await service().init(owner, { ...input, requestId: await requestId(database, id) });
  expect(retry.id).toBe(id);
  await expect(service().init(owner, { ...input, size: 1, requestId: await requestId(database, id) }))
    .rejects.toMatchObject({ code: "UPLOAD_REQUEST_CONFLICT" });

  const first = await service().presign(owner, id, 1);
  await fixture.transfer(first.url, left);

  // The first browser disappeared before acknowledgment. A fresh service recovers the part from S3.
  const resumed = await service().status(owner, id, true);
  expect(resumed.parts.map(({ partNumber }) => partNumber)).toEqual([1]);
  expect(resumed.uploadedBytes).toBe(left.length);
  expect((await service().status(owner, id, false)).parts).toEqual(resumed.parts);
  const second = await service().presign(owner, id, 2);
  const etag = await fixture.transfer(second.url, right);
  await service().acknowledge(owner, id, 2, { etag, size: right.length });

  // Complete reaches the provider, then both its response and the immediate HEAD confirmation fail.
  const stalled = service({
    ...fixture.storage,
    async complete(...args) {
      await fixture.storage.complete(...args);
      throw new Error("Fixture lost the completion response.");
    },
    async head() {
      throw new Error("Fixture lost the following HEAD response.");
    },
  });
  await expect(stalled.complete(owner, id)).rejects.toMatchObject({ code: "UPLOAD_STORAGE_ERROR" });
  expect((await repository.get(owner, id)).state).toBe("completing");
  expect(await balances()).toEqual({ used: 0n, reserved: BigInt(9 * MiB) });

  const finishers = await Promise.allSettled([service().complete(owner, id), service().complete(owner, id)]);
  const completed = await service().complete(owner, id);
  expect(finishers.some((entry) => entry.status === "fulfilled")).toBe(true);
  for (const entry of finishers) {
    if (entry.status === "fulfilled") expect(entry.value).toEqual(completed);
    else expect(entry.reason).toMatchObject({ code: "UPLOAD_BUSY" });
  }
  expect(await fixture.digest(durable.objectKey)).toBe(sha256);
  expect(await balances()).toEqual({ used: BigInt(9 * MiB), reserved: 0n });
  const [record] = await database<{ count: number }[]>`
    SELECT count(*)::int AS count FROM file_versions v JOIN upload_outbox o ON o.version_id = v.id
    WHERE v.id = ${completed.versionId} AND v.expected_sha256 = ${sha256}
  `;
  expect(record?.count).toBe(1);

  const abandonedInput = request("Abandoned.bin", MiB);
  const lostInit = service({
    ...fixture.storage,
    async create(...args) {
      await fixture.storage.create(...args);
      throw new Error("Fixture lost the creation response.");
    },
  });
  await expect(lostInit.init(owner, abandonedInput)).rejects.toMatchObject({ code: "UPLOAD_STORAGE_ERROR" });
  expect(await balances()).toEqual({ used: BigInt(9 * MiB), reserved: BigInt(MiB) });
  const abandoned = await service().init(owner, abandonedInput);
  const abandonedRow = await repository.get(owner, abandoned.id);
  if (!abandonedRow.multipartId) throw new Error("Missing adopted multipart ID.");
  expect(await fixture.storage.findMultipart(abandonedRow.objectKey)).toEqual([abandonedRow.multipartId]);
  const failedAbort = service({ ...fixture.storage, async abort() { throw new Error("Fixture storage failure."); } });
  await expect(failedAbort.abort(owner, abandoned.id)).rejects.toMatchObject({ code: "UPLOAD_STORAGE_ERROR" });
  expect((await repository.get(owner, abandoned.id)).state).toBe("aborting");
  expect((await balances())?.reserved).toBe(BigInt(MiB));

  await database`UPDATE upload_sessions SET expires_at = now() - interval '1 minute' WHERE id = ${abandoned.id}`;
  expect(await service().reapExpired()).toEqual({ aborted: 1, failed: [] });
  await service().abort(owner, abandoned.id);
  expect((await fixture.storage.findMultipart(abandonedRow.objectKey))).toEqual([]);
  expect(await balances()).toEqual({ used: BigInt(9 * MiB), reserved: 0n });

  const empty = await service().init(owner, { ...request("Empty.bin", 0), fileId: completed.fileId });
  expect(empty.partCount).toBe(0);
  const newVersion = await service().complete(owner, empty.id);
  expect(newVersion).toMatchObject({ fileId: completed.fileId, versionNumber: 2 });
  expect(newVersion.versionId).not.toBe(completed.versionId);
  expect(await balances()).toEqual({ used: BigInt(9 * MiB), reserved: 0n });
  await expect(database`UPDATE file_versions SET object_key = 'changed' WHERE id = ${completed.versionId}`)
    .rejects.toMatchObject({ code: "23514" });
}

async function requestId(database: Database, id: string): Promise<string> {
  const [row] = await database<{ requestId: string }[]>`SELECT request_id AS "requestId" FROM upload_sessions WHERE id = ${id}`;
  if (!row) throw new Error("No stored request ID.");
  return row.requestId;
}

test.skipIf(process.env.CLOUDVAULT_INTEGRATION !== "1")("real multipart uploads resume, verify SHA-256, settle once, and reap expired reservations", async () => {
  const connection = databaseUrl(process.env.DATABASE_URL);
  const schema = `cloudvault_upload_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = createDatabase(connection.href);
  connection.searchParams.set("search_path", schema);
  const database = createDatabase(connection.href);
  const redis = new RedisClient(process.env.REDIS_URL ?? "redis://localhost:6379", { connectionTimeout: 2000, maxRetries: 1 });
  const clients = createStorageClients(readStorageConfig());
  const storage = createMultipartStorage(clients);
  const progress = createUploadProgress(redis);

  try {
    await admin`CREATE SCHEMA ${admin(schema)}`;
    await migrate(database);
    await verifyUploadLifecycle(database, {
      storage,
      progress,
      async transfer(url, bytes) {
        const response = await fetch(url, { method: "PUT", body: bytes });
        const etag = response.headers.get("ETag");
        if (!response.ok || !etag) throw new Error(`MinIO part upload failed with HTTP ${response.status}.`);
        return etag;
      },
      async digest(key) {
        const response = await clients.client.send(new GetObjectCommand({ Bucket: clients.bucket, Key: key }));
        if (!response.Body) throw new Error("MinIO returned an empty response body.");
        const stream = response.Body.transformToWebStream();
        const hash = createHash("sha256");
        for await (const chunk of stream) hash.update(chunk);
        return hash.digest("hex");
      },
    });
  } finally {
    try {
      const rows = await database<{ id: string; key: string }[]>`SELECT id, object_key AS key FROM upload_sessions`;
      for (const { id, key } of rows) {
        await progress.clear(id);
        for (const multipart of await storage.findMultipart(key)) await storage.abort(key, multipart);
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
