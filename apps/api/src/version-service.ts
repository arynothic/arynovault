import { createHash } from "node:crypto";
import {
  expectedPartSize, presentVersion, requireActiveUpload, uploadResult, UploadError, VersionError,
  type UploadRepository, type UploadRow, type VersionDeletion, type VersionRepository, type VersionRow,
} from "@cloudvault/db";
import {
  singleCopyMaxBytes, textPreviewMaxBytes, type FilePreview, type ObjectAccess, type RestoreResponse, type VersionListQuery,
} from "@cloudvault/shared";
import { versionObjectKey, type MultipartStorage, type ReadObjectOptions, type StorageObject, type VersionStorage } from "@cloudvault/storage";
import type { ApiConfig } from "./config";
import { contentDisposition, previewKind } from "./preview-policy";
import type { UploadProgress } from "./upload-progress";
import { multipartPlan } from "./upload-protocol";
import { createUploadCleanup, objectETag, openMultipart, storageCall, storageError, verifiedParts } from "./upload-service";

const copyBatchSize = 12;
const copyConcurrency = 3;

function restorePlan(size: number) {
  const chunkSize = Math.max(256 * 1024 ** 2, multipartPlan(size).chunkSize);
  return { chunkSize, partCount: Math.ceil(size / chunkSize) };
}

interface VersionServices {
  versions: VersionRepository;
  restores: UploadRepository;
  storage: VersionStorage;
  multipart: MultipartStorage;
  progress: UploadProgress;
  settings: Pick<ApiConfig["uploads"], "ttlSeconds" | "maxActive"> & ApiConfig["versions"];
}

export function createVersionService({ versions, restores, storage, multipart, progress, settings }: VersionServices) {
  const cleanup = createUploadCleanup(restores, multipart, progress);

  async function access(options: Omit<ReadObjectOptions, "expiresIn">): Promise<ObjectAccess> {
    const { readUrlSeconds } = settings;
    try {
      const url = await storage.signRead({ ...options, expiresIn: readUrlSeconds });
      return { url, expiresIn: readUrlSeconds, headers: options.range ? { Range: options.range } : {} };
    } catch {
      throw new VersionError("VERSION_STORAGE_ERROR", "Object storage could not generate this link. Try again.");
    }
  }

  /** Copies stay at the provider. Each request copies a bounded batch of missing byte ranges. */
  async function copyMissingParts(session: UploadRow, source: VersionRow) {
    const multipartId = session.multipartId;
    if (multipartId === null) throw storageError();
    const previous = await storageCall(() => multipart.listParts(session.objectKey, multipartId));
    if (previous === null) throw storageError();
    const parts = verifiedParts(session, previous);
    const present = new Set(parts.map((part) => part.partNumber));
    const missing: number[] = [];
    for (let number = 1; number <= session.partCount && missing.length < copyBatchSize; number++) {
      if (!present.has(number)) missing.push(number);
    }

    for (let offset = 0; offset < missing.length; offset += copyConcurrency) {
      const results = await Promise.allSettled(missing.slice(offset, offset + copyConcurrency).map((number) =>
        storage.copyPart({ key: source.objectKey, etag: source.etag }, session.objectKey, multipartId, number,
          (number - 1) * Number(session.chunkSize), expectedPartSize(session, number))));
      if (results.some((result) => result.status === "rejected")) throw storageError();
    }
    const confirmed = await storageCall(() => multipart.listParts(session.objectKey, multipartId));
    if (confirmed === null) throw storageError();
    return verifiedParts(session, confirmed);
  }

  async function purge(record: VersionDeletion): Promise<void> {
    if (record.purgedAt !== null) return;

    const keys = new Set([record.objectKey, record.thumbnailKey, record.previewKey]);
    for (const key of keys) {
      if (key === null) continue;
      const object = await multipart.head(key);
      if (object === null) continue;
      if (key === record.objectKey && object.uploadId !== record.id) {
        throw new Error("Version object metadata does not match the deletion record.");
      }
      await multipart.deleteUnpublished(key, object.providerVersionId);
      if (await multipart.head(key)) throw new Error("Version object cleanup is incomplete.");
    }
    await versions.recordPurge(record.id);
  }

  return {
    list: (ownerId: string, fileId: string, query: VersionListQuery) => versions.list(ownerId, fileId, query),
    async download(ownerId: string, fileId: string, versionId?: string) {
      const { name, version } = await versions.get(ownerId, fileId, versionId);
      const link = await access({ key: version.objectKey, contentType: "application/octet-stream", disposition: contentDisposition("attachment", name) });
      return { ...link, name, version: presentVersion(version) };
    },
    async preview(ownerId: string, fileId: string, versionId?: string): Promise<FilePreview> {
      const { name, version } = await versions.get(ownerId, fileId, versionId);
      const kind = previewKind(version.mimeType);
      const truncated = kind === "text" && version.sizeBytes > BigInt(textPreviewMaxBytes);
      const disposition = contentDisposition("inline", name);
      const link = kind === "unsupported" ? null : await access({
        key: version.objectKey, contentType: kind === "text" ? "text/plain; charset=utf-8" : version.mimeType, disposition,
        ...(truncated ? { range: `bytes=0-${textPreviewMaxBytes - 1}` } : {}),
      });
      const thumbnail = kind === "image" && version.thumbnailKey !== null
        ? await access({ key: version.thumbnailKey, contentType: "image/webp", disposition })
        : null;

      return { name, version: presentVersion(version), kind, access: link, thumbnail, truncated };
    },
    async restore(ownerId: string, fileId: string, sourceId: string, requestId: string): Promise<RestoreResponse> {
      const fingerprint = createHash("sha256").update(JSON.stringify(["restore", fileId, sourceId])).digest("hex");
      let reserved = await restores.findRequest(ownerId, requestId);
      if (reserved) {
        if (reserved.requestFingerprint !== fingerprint) {
          throw new UploadError("UPLOAD_REQUEST_CONFLICT", "This request ID belongs to a different restore.");
        }
        const result = uploadResult(reserved);
        if (result) return { state: "completed", restoreId: reserved.id, result };
        if (reserved.state === "aborting" || reserved.state === "aborted") {
          throw new UploadError("UPLOAD_STATE_CONFLICT", "This restore was canceled.");
        }
      }

      const { name, version: source } = await versions.get(ownerId, fileId, sourceId, "editor");
      if (!reserved) {
        const id = crypto.randomUUID();
        const size = Number(source.sizeBytes);
        const sha256 = source.sha256 ?? source.expectedSha256;
        reserved = await restores.reserve(ownerId, {
          requestId, name, size, mimeType: source.mimeType, parentId: null, fileId,
          ...(sha256 === null ? {} : { sha256 }),
        }, {
          id, objectKey: (billedOwner) => versionObjectKey(billedOwner, id), fingerprint, ...restorePlan(size),
          maxActive: settings.maxActive, ttlSeconds: settings.ttlSeconds, restoreSourceId: source.id,
        });
      }

      return restores.control(ownerId, reserved.id, async (session, control) => {
        const existingResult = uploadResult(session);
        if (existingResult) return { state: "completed", restoreId: session.id, result: existingResult };
        if (session.state === "aborted" || session.state === "aborting") {
          throw new UploadError("UPLOAD_STATE_CONFLICT", "This restore was canceled.");
        }

        const finish = async (object: StorageObject): Promise<RestoreResponse> => {
          const result = await control.publish(objectETag(session, object));
          return { state: "completed", restoreId: session.id, result };
        };
        if (session.state === "completing") {
          const object = await storageCall(() => multipart.head(session.objectKey));
          if (object) return finish(object);
        }
        if (session.expiresAt.getTime() <= Date.now()) throw new UploadError("UPLOAD_EXPIRED", "This restore has expired.");

        const useMultipart = source.sizeBytes > BigInt(singleCopyMaxBytes);
        if (session.state === "initializing") {
          session = await control.activate(useMultipart ? await openMultipart(multipart, session) : null);
        }
        if (session.state === "active") requireActiveUpload(session);

        const parts = useMultipart ? await copyMissingParts(session, source) : [];
        if (useMultipart) {
          await control.reconcile(parts);
          if (parts.length < session.partCount) {
            return { state: "copying", restoreId: session.id, completedParts: parts.length, totalParts: session.partCount };
          }
        }

        await control.beginCompletion();
        try {
          if (session.multipartId === null) {
            await storage.copy({ key: source.objectKey, etag: source.etag }, session.objectKey, session.id);
          } else {
            await multipart.complete(session.objectKey, session.multipartId, parts);
          }
        } catch {
          const object = await storageCall(() => multipart.head(session.objectKey));
          if (object) return finish(object);
          throw storageError();
        }

        const object = await storageCall(() => multipart.head(session.objectKey));
        if (!object) throw storageError();
        return finish(object);
      });
    },
    async cancelRestore(ownerId: string, fileId: string, id: string) {
      const session = await restores.get(ownerId, id);
      if (session.existingFileId !== fileId) throw new UploadError("NOT_FOUND", "This restore could not be found.");
      await cleanup.abort(ownerId, id);
    },
    async delete(ownerId: string, fileId: string, versionId: string) {
      const deletion = await versions.delete(ownerId, fileId, versionId);
      try {
        await purge(deletion);
        return true;
      } catch {
        return false;
      }
    },
    async maintain(limit = 20) {
      const expired = await cleanup.reapExpired(limit);
      const failed: string[] = [];
      let purged = 0;
      for (const record of await versions.pending(limit)) {
        try {
          await purge(record);
          purged += 1;
        } catch {
          failed.push(record.id);
        }
      }
      return { expired, purged, failed };
    },
  };
}

export type VersionService = ReturnType<typeof createVersionService>;
