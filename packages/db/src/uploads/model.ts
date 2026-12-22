import type { ErrorCode, UploadResult, UploadState } from "@cloudvault/shared";
import type { DriveSql } from "../drive/items";

type UploadErrorCode = Extract<ErrorCode,
  "NOT_FOUND" | "QUOTA_EXCEEDED" | "UPLOAD_TOO_LARGE" | "UPLOAD_TYPE_MISMATCH" | "UPLOAD_REQUEST_CONFLICT"
  | "UPLOAD_BUSY" | "UPLOAD_EXPIRED" | "UPLOAD_STATE_CONFLICT" | "UPLOAD_TARGET_UNAVAILABLE"
  | "INVALID_UPLOAD_PART" | "UPLOAD_PARTS_INCOMPLETE" | "UPLOAD_STORAGE_ERROR">;

export class UploadError extends Error {
  constructor(readonly code: UploadErrorCode, message: string) {
    super(message);
  }
}

export interface UploadRow {
  id: string;
  ownerId: string;
  actorId: string;
  requestFingerprint: string;
  parentId: string | null;
  existingFileId: string | null;
  restoreSourceId: string | null;
  name: string;
  mimeType: string;
  expectedSize: bigint;
  chunkSize: bigint;
  partCount: number;
  sha256: string | null;
  changeNote: string | null;
  objectKey: string;
  multipartId: string | null;
  state: UploadState;
  expiresAt: Date;
  fileId: string | null;
  versionNumber: number | null;
}

export function uploadColumns(sql: DriveSql) {
  return sql`
    id, owner_id AS "ownerId", actor_id AS "actorId", request_fingerprint AS "requestFingerprint", parent_id AS "parentId",
    existing_file_id AS "existingFileId", restore_source_id AS "restoreSourceId",
    name, mime_type AS "mimeType", expected_size AS "expectedSize",
    chunk_size AS "chunkSize", part_count AS "partCount", expected_sha256 AS "sha256", change_note AS "changeNote",
    object_key AS "objectKey", multipart_id AS "multipartId", state, expires_at AS "expiresAt",
    file_id AS "fileId", version_number AS "versionNumber"
  `;
}

export function uploadResult(session: UploadRow): UploadResult | null {
  if (session.state !== "completed" || session.fileId === null || session.versionNumber === null) return null;
  return { fileId: session.fileId, versionId: session.id, versionNumber: session.versionNumber };
}

export function requireActiveUpload(session: UploadRow): void {
  if (session.state !== "active") throw new UploadError("UPLOAD_STATE_CONFLICT", "This upload is not accepting parts.");
  if (session.expiresAt.getTime() <= Date.now()) throw new UploadError("UPLOAD_EXPIRED", "This upload session has expired.");
}

export function expectedPartSize(session: UploadRow, partNumber: number): number {
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > session.partCount) {
    throw new UploadError("INVALID_UPLOAD_PART", "Part number is outside this upload.");
  }
  const chunk = Number(session.chunkSize);
  return Math.min(chunk, Number(session.expectedSize) - (partNumber - 1) * chunk);
}
