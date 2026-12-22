import { createHash } from "node:crypto";
import {
  expectedPartSize, requireActiveUpload, uploadResult, UploadError, type UploadRepository, type UploadRow,
} from "@cloudvault/db";
import { eTagSchema, type UploadedPart, type UploadInitInput, type UploadPartInput, type UploadStatus } from "@cloudvault/shared";
import { versionObjectKey, type MultipartStorage, type StorageObject } from "@cloudvault/storage";
import { multipartPlan, uploadMimeType } from "./upload-protocol";
import type { UploadProgress } from "./upload-progress";

interface UploadSettings {
  maxFileBytes: number;
  ttlSeconds: number;
  presignSeconds: number;
  maxActive: number;
}

export function storageError() {
  return new UploadError("UPLOAD_STORAGE_ERROR", "Object storage could not confirm the operation. Try again.");
}

export async function storageCall<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw storageError();
  }
}

function present(session: UploadRow, parts: UploadedPart[]): UploadStatus {
  return {
    id: session.id, state: session.state, expectedSize: Number(session.expectedSize), chunkSize: Number(session.chunkSize),
    partCount: session.partCount, expiresAt: session.expiresAt.toISOString(), parts,
    uploadedBytes: session.state === "completed" ? Number(session.expectedSize) : parts.reduce((sum, part) => sum + part.size, 0),
    result: uploadResult(session),
  };
}

export function objectETag(session: UploadRow, object: StorageObject): string {
  const etag = eTagSchema.safeParse(object.etag);
  if (object.uploadId !== session.id || object.size !== Number(session.expectedSize) || !etag.success) {
    throw storageError();
  }
  return etag.data;
}

/** Discover an upload after a lost create response and clear duplicate provider sessions. */
export function openMultipart(storage: MultipartStorage, session: UploadRow): Promise<string> {
  return storageCall(async () => {
    const available = await storage.findMultipart(session.objectKey);
    const adopted = available[0];
    const id = adopted ?? await storage.create(session.objectKey, session.id);
    const uploads = adopted === undefined ? await storage.findMultipart(session.objectKey) : available;
    for (const duplicate of uploads) {
      if (duplicate !== id) await storage.abort(session.objectKey, duplicate);
    }
    return id;
  });
}

export function verifiedParts(session: UploadRow, remote: UploadedPart[]): UploadedPart[] {
  const verified = new Map<number, UploadedPart>();
  for (const part of remote) {
    if (!Number.isInteger(part.partNumber) || part.partNumber < 1 || part.partNumber > session.partCount) continue;
    const etag = eTagSchema.safeParse(part.etag);
    if (part.size === expectedPartSize(session, part.partNumber) && etag.success) {
      verified.set(part.partNumber, { partNumber: part.partNumber, size: part.size, etag: etag.data });
    }
  }
  return [...verified.values()].sort((a, b) => a.partNumber - b.partNumber);
}

function providerPartError(error: unknown) {
  return error instanceof Error && ["InvalidPart", "InvalidPartOrder", "EntityTooSmall"].includes(error.name);
}

export function createUploadService(
  repository: UploadRepository,
  storage: MultipartStorage,
  progress: UploadProgress,
  settings: UploadSettings,
) {
  async function listedParts(session: UploadRow): Promise<UploadedPart[] | null> {
    if (session.partCount === 0) return [];
    if (session.multipartId === null) throw storageError();

    const multipartId = session.multipartId;
    const remote = await storageCall(() => storage.listParts(session.objectKey, multipartId));
    if (remote === null) return null;

    return verifiedParts(session, remote);
  }


  return {
    async init(ownerId: string, input: UploadInitInput): Promise<UploadStatus> {
      if (input.size > settings.maxFileBytes) {
        throw new UploadError("UPLOAD_TOO_LARGE", "This file exceeds the configured upload size limit.");
      }
      const request = { ...input, mimeType: uploadMimeType(input.name, input.mimeType) };
      const id = crypto.randomUUID();
      const fingerprint = createHash("sha256").update(JSON.stringify([
        request.name, request.mimeType, request.size, request.parentId, request.fileId, request.sha256, request.changeNote,
      ])).digest("hex");
      const reserved = await repository.reserve(ownerId, request, {
        ...multipartPlan(request.size), id, fingerprint, objectKey: (billedOwner) => versionObjectKey(billedOwner, id),
        ttlSeconds: settings.ttlSeconds, maxActive: settings.maxActive,
      });
      if (reserved.state !== "initializing") return present(reserved, await repository.verifiedParts(reserved.id));

      return repository.control(ownerId, reserved.id, async (session, control) => {
        if (session.state !== "initializing") return present(session, []);
        if (session.expiresAt.getTime() <= Date.now()) throw new UploadError("UPLOAD_EXPIRED", "This upload session has expired.");
        const multipartId = session.partCount === 0 ? null : await openMultipart(storage, session);

        return present(await control.activate(multipartId), []);
      });
    },
    async presign(ownerId: string, id: string, part: number) {
      const session = await repository.get(ownerId, id);
      requireActiveUpload(session);
      const size = expectedPartSize(session, part);
      const lifetime = Math.floor((session.expiresAt.getTime() - Date.now()) / 1000);
      if (lifetime < 1) throw new UploadError("UPLOAD_EXPIRED", "This upload session has expired.");
      const expiresIn = Math.min(settings.presignSeconds, lifetime);
      const multipartId = session.multipartId;
      if (multipartId === null) throw storageError();
      const url = await storageCall(() => storage.presign(session.objectKey, multipartId, part, size, expiresIn));
      return { url, method: "PUT", partNumber: part, size, expiresIn };
    },
    acknowledge(ownerId: string, id: string, partNumber: number, part: UploadPartInput) {
      return repository.acknowledge(ownerId, id, partNumber, part);
    },
    async status(ownerId: string, id: string, refresh: boolean): Promise<UploadStatus> {
      const session = await repository.get(ownerId, id);
      if (session.state === "completed" || session.state === "aborted" || session.state === "initializing") {
        return present(session, []);
      }
      if (!refresh || session.state !== "active") {
        return present(session, await progress.read(id) ?? await repository.verifiedParts(id));
      }

      return repository.control(ownerId, id, async (current, control) => {
        if (current.state !== "active") return present(current, []);
        const parts = await listedParts(current);
        if (parts === null) throw storageError();
        await control.reconcile(parts);
        await progress.write(id, parts, current.expiresAt);
        return present(current, parts);
      });
    },
    async complete(ownerId: string, id: string) {
      return repository.control(ownerId, id, async (session, control) => {
        const completed = uploadResult(session);
        if (completed) return completed;
        if (session.state !== "active" && session.state !== "completing") {
          throw new UploadError("UPLOAD_STATE_CONFLICT", "This upload is not ready to complete.");
        }
        if (session.state === "active") requireActiveUpload(session);

        const finish = async (object: StorageObject) => {
          const result = await control.publish(objectETag(session, object));
          await progress.clear(id);
          return result;
        };

        if (session.state === "completing") {
          const existing = await storageCall(() => storage.head(session.objectKey));
          if (existing) return finish(existing);
          if (session.expiresAt.getTime() <= Date.now()) throw new UploadError("UPLOAD_EXPIRED", "This upload session has expired.");
        }

        const parts = await listedParts(session);
        if (parts === null) throw storageError();
        await control.reconcile(parts);
        if (parts.length !== session.partCount || parts.reduce((bytes, part) => bytes + part.size, 0) !== Number(session.expectedSize)) {
          if (session.state === "completing") await control.reopen();
          throw new UploadError("UPLOAD_PARTS_INCOMPLETE", "Upload the remaining parts before completing this file.");
        }

        await control.beginCompletion();
        try {
          if (session.multipartId === null) await storage.putEmpty(session.objectKey, session.id);
          else await storage.complete(session.objectKey, session.multipartId, parts);
        } catch (error) {
          const existing = await storageCall(() => storage.head(session.objectKey));
          if (existing) return finish(existing);
          if (providerPartError(error)) {
            await control.reopen();
            throw new UploadError("UPLOAD_PARTS_INCOMPLETE", "Part contents changed. Refresh upload status and retry.");
          }
          throw storageError();
        }
        const object = await storageCall(() => storage.head(session.objectKey));
        if (!object) throw storageError();
        return finish(object);
      });
    },
    ...createUploadCleanup(repository, storage, progress),
  };
}

export function createUploadCleanup(repository: UploadRepository, storage: MultipartStorage, progress: UploadProgress) {
  async function abort(ownerId: string, id: string) {
    await repository.control(ownerId, id, async (session, control) => {
      if (session.state === "aborted") return;
      if (session.state === "completed") throw new UploadError("UPLOAD_STATE_CONFLICT", "A published upload cannot be canceled.");
      await control.beginAbort();

      await storageCall(async () => {
        if (session.partCount > 0) {
          const uploads = new Set(await storage.findMultipart(session.objectKey));
          if (session.multipartId !== null) uploads.add(session.multipartId);
          for (const multipartId of uploads) await storage.abort(session.objectKey, multipartId);
          if ((await storage.findMultipart(session.objectKey)).length > 0) throw storageError();
        }

        const object = await storage.head(session.objectKey);
        if (object) {
          if (object.uploadId !== session.id) throw storageError();
          await storage.deleteUnpublished(session.objectKey, object.providerVersionId);
          if (await storage.head(session.objectKey)) throw storageError();
        }
      });

      await control.finishAbort();
      await progress.clear(id);
    });
  }


  return {
    abort,
    /** The worker can retry individual expired sessions without losing the rest of a maintenance batch. */
    async reapExpired(limit = 20) {
      const expired = await repository.expired(limit);
      const failed: string[] = [];
      let aborted = 0;
      for (const { ownerId, id } of expired) {
        try {
          await abort(ownerId, id);
          aborted += 1;
        } catch {
          failed.push(id);
        }
      }
      return { aborted, failed };
    },
  };
}

export type UploadService = ReturnType<typeof createUploadService>;
