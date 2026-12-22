import type { UploadResult } from "@cloudvault/shared";
import { requireDriveAccess } from "../drive/access";
import { DriveError } from "../drive/cursor";
import { requireFolder, requireItem, type DriveSql } from "../drive/items";
import { appendDriveActivity, lockDriveOwner } from "../drive/mutations";
import { UploadError, type UploadRow } from "./model";

export async function validateUploadTarget(sql: DriveSql, session: Pick<UploadRow, "ownerId" | "actorId" | "existingFileId" | "parentId">) {
  const target = session.existingFileId ?? session.parentId;
  if (target === null && session.actorId !== session.ownerId) {
    throw new DriveError("FORBIDDEN", "This upload requires a writable target.");
  }
  if (target !== null) {
    const access = await requireDriveAccess(sql, session.actorId, target, "editor");
    if (access.ownerId !== session.ownerId) throw new DriveError("NOT_FOUND", "This upload target could not be found.");
  }
  if (session.existingFileId === null) {
    await requireFolder(sql, session.ownerId, session.parentId);
    return;
  }
  const item = await requireItem(sql, session.ownerId, session.existingFileId);
  if (item.kind !== "file") throw new DriveError("NOT_FOUND", "This file could not be found.");
}

export async function requirePublishableTarget(sql: DriveSql, session: UploadRow) {
  try {
    await validateUploadTarget(sql, session);
  } catch (error) {
    if (error instanceof DriveError) {
      throw new UploadError("UPLOAD_TARGET_UNAVAILABLE", "Restore the target location or cancel this upload.");
    }
    throw error;
  }
}

/** Publish an immutable version, settle the reservation, and record pending worker work in one transaction. */
export async function publishUpload(sql: DriveSql, session: UploadRow, etag: string): Promise<UploadResult> {
  await lockDriveOwner(sql, session.ownerId);
  const [locked] = await sql<{ state: string }[]>`
    SELECT state FROM upload_sessions WHERE id = ${session.id} AND owner_id = ${session.ownerId} FOR UPDATE
  `;
  if (locked?.state !== "completing") throw new UploadError("UPLOAD_STATE_CONFLICT", "This upload is not completing.");

  await requirePublishableTarget(sql, session);
  const fileId = session.existingFileId ?? session.id;
  let name = session.name;
  if (session.existingFileId === null) {
    await sql`
      INSERT INTO drive_items (id, owner_id, parent_id, kind, name, mime_type, size_bytes)
      VALUES (${fileId}, ${session.ownerId}, ${session.parentId}, 'file', ${name}, ${session.mimeType}, ${session.expectedSize})
    `;
  } else {
    const [file] = await sql<{ name: string }[]>`
      SELECT name FROM drive_items WHERE owner_id = ${session.ownerId} AND id = ${fileId} FOR UPDATE
    `;
    if (!file) throw new UploadError("UPLOAD_TARGET_UNAVAILABLE", "Restore the target location or cancel this upload.");
    name = file.name;
  }

  const [inserted] = await sql<{ versionNumber: number }[]>`
    INSERT INTO file_versions (id, owner_id, file_id, version_number, object_key, size_bytes, mime_type, etag, expected_sha256, uploader_id, change_note, restored_from_version_id)
    SELECT ${session.id}, ${session.ownerId}, ${fileId}, COALESCE(MAX(version_number), 0) + 1,
      ${session.objectKey}, ${session.expectedSize}, ${session.mimeType}, ${etag},
      ${session.sha256}, ${session.actorId}, ${session.changeNote}, ${session.restoreSourceId}
    FROM file_versions WHERE file_id = ${fileId}
    RETURNING version_number AS "versionNumber"
  `;
  if (!inserted) throw new Error("The uploaded version was not inserted.");
  const { versionNumber } = inserted;

  await sql`
    UPDATE drive_items SET current_version_id = ${session.id}, updated_at = clock_timestamp(),
      size_bytes = ${session.expectedSize}, mime_type = ${session.mimeType}
    WHERE owner_id = ${session.ownerId} AND id = ${fileId}
  `;
  await sql`
    UPDATE users SET reserved_bytes = reserved_bytes - ${session.expectedSize}, used_bytes = used_bytes + ${session.expectedSize}
    WHERE id = ${session.ownerId}
  `;
  await sql`
    UPDATE upload_sessions SET state = 'completed', file_id = ${fileId}, version_number = ${versionNumber},
      finished_at = clock_timestamp()
    WHERE id = ${session.id} AND owner_id = ${session.ownerId}
  `;
  await appendDriveActivity(sql, session.ownerId, session.actorId, { id: fileId, name },
    session.restoreSourceId !== null ? "version_restored"
      : session.existingFileId === null ? "file_uploaded" : "version_uploaded",
    { versionId: session.id, versionNumber, ...(session.restoreSourceId === null ? {} : { sourceVersionId: session.restoreSourceId }) });
  await sql`INSERT INTO upload_outbox (version_id) VALUES (${session.id})`;
  return { fileId, versionId: session.id, versionNumber };
}

export async function releaseUploadReservation(sql: DriveSql, session: UploadRow): Promise<void> {
  await lockDriveOwner(sql, session.ownerId);
  const [aborted] = await sql<{ id: string }[]>`
    UPDATE upload_sessions SET state = 'aborted', finished_at = clock_timestamp()
    WHERE id = ${session.id} AND owner_id = ${session.ownerId} AND state = 'aborting'
    RETURNING id
  `;
  if (!aborted) throw new UploadError("UPLOAD_STATE_CONFLICT", "This upload is not aborting.");
  await sql`DELETE FROM upload_parts WHERE upload_id = ${session.id}`;
  await sql`
    UPDATE users SET reserved_bytes = reserved_bytes - ${session.expectedSize}
    WHERE id = ${session.ownerId}
  `;
}
