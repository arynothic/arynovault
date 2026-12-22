import { createHash } from "node:crypto";
import { createDriveRepository, createQuotaRepository, createUploadRepository, createVersionRepository, type Database } from "@cloudvault/db";
import type { FileJob } from "@cloudvault/jobs";
import { thumbnailObjectKey, versionObjectKey, type ProcessingStorage } from "@cloudvault/storage";
import { expect } from "bun:test";
import sharp from "sharp";
import { createUploadService } from "../../api/src/upload-service";
import type { UploadFixture } from "../../api/tests/uploads.integration.test";
import { createMaintenanceProcessor } from "../src/maintenance";
import { createFileProcessor } from "../src/processing";

export type WorkerFixture = Pick<UploadFixture, "storage" | "progress" | "transfer"> & { processing: ProcessingStorage };

export async function verifyWorker(database: Database, fixture: WorkerFixture) {
  const drive = createDriveRepository(database);
  const uploads = createUploadRepository(database);
  const versions = createVersionRepository(database);
  const quota = createQuotaRepository(database);
  const service = createUploadService(uploads, fixture.storage, fixture.progress, {
    maxFileBytes: 100_000, ttlSeconds: 600, presignSeconds: 60, maxActive: 10,
  });
  const owner = crypto.randomUUID();
  await database`INSERT INTO users (id, email, display_name, password_hash, quota_bytes)
    VALUES (${owner}, ${`${owner}@example.test`}, 'Worker fixture', 'fixture', 100000)`;
  const folder = await drive.createFolder(owner, { name: "Folder", parentId: null });
  const child = await drive.createFolder(owner, { name: "Nested", parentId: folder.id });
  const png = new Uint8Array(await sharp({ create: { width: 14, height: 12, channels: 3, background: "blue" } }).png().toBuffer());
  const digest = createHash("sha256").update(png).digest("hex");

  async function upload(bytes: Uint8Array<ArrayBuffer>, name: string, mimeType: string, claimedHash: string, fileId?: string) {
    const target = fileId === undefined ? { parentId: child.id } : { parentId: null, fileId };
    const session = await service.init(owner, { requestId: crypto.randomUUID(), name, mimeType, size: bytes.length, sha256: claimedHash, ...target });
    const signed = await service.presign(owner, session.id, 1);
    const etag = await fixture.transfer(signed.url, bytes);
    await service.acknowledge(owner, session.id, 1, { etag, size: bytes.length });
    return service.complete(owner, session.id);
  }

  const good = await upload(png, "Garden.png", "image/png", digest);
  const wrong = await upload(png, "Other.png", "image/png", "a".repeat(64));
  const next = await upload(png, "Garden.png", "image/png", digest, good.fileId);
  expect((await versions.get(owner, good.fileId, good.versionId)).version).toMatchObject({ processingStatus: "pending" });

  type TestJob = Pick<FileJob, "name" | "data" | "opts" | "attemptsMade">;
  const queued: TestJob[] = [];
  const enqueue = async (name: TestJob["name"], id: string) => {
    queued.push({ name, data: { versionId: id }, opts: { attempts: 3 }, attemptsMade: 0 });
  };
  const processor = createFileProcessor(database, fixture.processing, enqueue);
  const settings = { batchSize: 20, trashDays: 1, pruneDays: 1, keepVersions: 1, pruneDryRun: true };
  const maintain = createMaintenanceProcessor(database, fixture.storage, fixture.progress, enqueue, settings);
  const lostPublish = createMaintenanceProcessor(database, fixture.storage, fixture.progress, async (name, id) => {
    await enqueue(name, id);
    throw new Error("Fixture interrupted after enqueue.");
  }, settings);
  await expect(lostPublish({ name: "outbox-dispatch" })).rejects.toThrow("Fixture interrupted after enqueue.");
  expect(queued).toHaveLength(1);
  expect(await maintain({ name: "outbox-dispatch" })).toEqual({ dispatched: 3 });
  expect(await maintain({ name: "outbox-dispatch" })).toEqual({ dispatched: 0 });
  await database`UPDATE upload_outbox SET dispatched_at = clock_timestamp() - interval '16 minutes' WHERE version_id = ${good.versionId}`;
  const replay = createMaintenanceProcessor(database, fixture.storage, fixture.progress, async (name, id, previous) => {
    expect(previous).toBe(true);
    await enqueue(name, id);
  }, settings);
  expect(await replay({ name: "outbox-dispatch" })).toEqual({ dispatched: 1 });
  const metadata = queued.splice(0, queued.length);
  const verify = metadata.find(({ data }) => data.versionId === good.versionId);
  const mismatch = metadata.find(({ data }) => data.versionId === wrong.versionId);
  if (!verify || !mismatch) throw new Error("Expected metadata jobs.");
  await expect(processor(mismatch)).rejects.toThrow("checksum does not match");
  expect((await versions.get(owner, wrong.fileId)).version).toMatchObject({
    processingStatus: "failed", processingError: "integrity_mismatch", sha256: digest,
  });

  expect(await processor(verify)).toBe("queued");
  expect(await processor(verify)).toBe("queued");
  const thumbnail = queued.shift();
  if (!thumbnail) throw new Error("Expected a thumbnail job.");
  const interrupted = createFileProcessor(database, {
    ...fixture.processing,
    async thumbnail(...args) {
      await fixture.processing.thumbnail(...args);
      throw new Error("Fixture lost the thumbnail write response.");
    },
  }, enqueue);
  await expect(interrupted(thumbnail)).rejects.toThrow("Fixture lost the thumbnail write response.");
  expect(await processor(thumbnail)).toBe("generated");
  expect(await processor(thumbnail)).toBe("skipped");
  const key = thumbnailObjectKey(owner, good.versionId);
  const derivative = await fixture.storage.head(key);
  expect(derivative).toMatchObject({ uploadId: good.versionId });
  if (!derivative?.etag) throw new Error("Expected a derivative ETag.");
  const thumbnailBytes: Uint8Array[] = [];
  for await (const bytes of await fixture.processing.stream(key, derivative.etag, AbortSignal.timeout(10_000))) thumbnailBytes.push(bytes);
  expect(await sharp(Buffer.concat(thumbnailBytes)).metadata()).toMatchObject({ format: "webp", width: 14, height: 12 });
  expect((await versions.get(owner, good.fileId, good.versionId)).version).toMatchObject({
    sha256: digest, processingStatus: "ready", thumbnailKey: key, metadata: { width: 14, height: 12, format: "png" },
  });

  const pending = await service.init(owner, { name: "Abandoned.bin", size: 9, requestId: crypto.randomUUID(), mimeType: "application/octet-stream", parentId: child.id });
  await database`UPDATE upload_sessions SET expires_at = clock_timestamp() - interval '1 second' WHERE id = ${pending.id}`;
  const pendingKey = versionObjectKey(owner, pending.id);
  expect(await fixture.storage.findMultipart(pendingKey)).toHaveLength(1);
  await database`UPDATE users SET reserved_bytes = 12 WHERE id = ${owner}`;
  expect(await maintain({ name: "quota-reconciliation" })).toMatchObject({ repaired: 1 });
  expect(await quota.get(owner)).toMatchObject({ usedBytes: String(png.length * 3), reservedBytes: "9" });
  expect(await maintain({ name: "stale-upload-reaper" })).toEqual({ aborted: 1 });
  expect(await fixture.storage.findMultipart(pendingKey)).toEqual([]);
  expect(await quota.get(owner)).toMatchObject({ reservedBytes: "0" });

  // Use a short interval so immutable creation dates never need fixture overrides.
  expect(Array.from(await versions.pruningCandidates(0, 1, 20))).toEqual([{ id: good.versionId, fileId: good.fileId, ownerId: owner }]);
  const prunePolicy = { ...settings, pruneDays: 0.000000001 };
  const dry = createMaintenanceProcessor(database, fixture.storage, fixture.progress, enqueue, prunePolicy);
  expect(await dry({ name: "version-pruning" })).toEqual({ candidates: 1, removed: 0, dryRun: true });
  expect(await versions.prune(owner, good.fileId, next.versionId, 0, 1)).toBeNull();
  const prune = createMaintenanceProcessor(database, fixture.storage, fixture.progress, enqueue, { ...prunePolicy, pruneDryRun: false });
  expect(await prune({ name: "version-pruning" })).toEqual({ candidates: 1, removed: 1, dryRun: false });
  expect(await quota.get(owner)).toMatchObject({ usedBytes: String(png.length * 2), reservedBytes: "0" });

  const fresh = await service.init(owner, { name: "Pending.bin", size: 3, requestId: crypto.randomUUID(), mimeType: "application/octet-stream", parentId: child.id });
  await drive.trash(owner, folder.id);
  await database`UPDATE drive_items SET trashed_at = clock_timestamp() - interval '2 days' WHERE id = ${folder.id}`;
  await expect(drive.purge(owner, folder.id)).rejects.toMatchObject({ code: "UPLOAD_STATE_CONFLICT" });
  expect(await maintain({ name: "trash-garbage-collector" })).toMatchObject({ purged: 0, deferred: 1, objects: 1 });
  expect(await fixture.storage.head(key)).toBeNull();
  expect(await fixture.storage.head(versionObjectKey(owner, next.versionId))).not.toBeNull();
  await service.abort(owner, fresh.id);

  const flaky = createMaintenanceProcessor(database, {
    ...fixture.storage,
    async deleteUnpublished() { throw new Error("Fixture object store unavailable."); },
  }, fixture.progress, enqueue, settings);
  await expect(flaky({ name: "trash-garbage-collector" })).rejects.toThrow("Retrying garbage collection");
  expect(await quota.get(owner)).toMatchObject({ usedBytes: "0", reservedBytes: "0", trashBytes: "0" });
  await expect(drive.get(owner, child.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await maintain({ name: "trash-garbage-collector" })).toMatchObject({ purged: 0, objects: 2 });
  expect(await fixture.storage.head(versionObjectKey(owner, next.versionId))).toBeNull();
  expect(await fixture.storage.head(versionObjectKey(owner, wrong.versionId))).toBeNull();
  expect(await versions.pending(10)).toHaveLength(0);
  const activity = await drive.activity(owner, { limit: 30 });
  expect(activity.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: "version_deleted", actorId: null, details: expect.objectContaining({ source: "retention" }) }),
    expect.objectContaining({ action: "item_purged", actorId: null, details: expect.objectContaining({ source: "retention" }) }),
  ]));
}
