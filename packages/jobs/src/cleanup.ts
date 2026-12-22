import { UploadError, withVersionLease, type Database, type UploadRepository, type VersionDeletion } from "@cloudvault/db";
import { thumbnailObjectKey, type MultipartStorage } from "@cloudvault/storage";

export function uploadProgressKey(id: string): string {
  return `cloudvault:upload:progress:${id}`;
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

export function createUploadCleanup(repository: UploadRepository, storage: MultipartStorage, progress: { clear(id: string): Promise<void> }) {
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

/** The same lease covers derivative writes and physical deletion, including a write whose response was lost. */
export async function purgeVersion(database: Database, multipart: MultipartStorage, record: VersionDeletion): Promise<void> {
  if (record.purgedAt !== null) return;
  await withVersionLease(database, record.id, async (sql) => {
    const keys = new Set([
      record.objectKey, record.thumbnailKey, record.previewKey, thumbnailObjectKey(record.ownerId, record.id),
    ]);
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
    await sql`UPDATE version_deletions SET purged_at = clock_timestamp() WHERE version_id = ${record.id} AND purged_at IS NULL`;
  });
}
