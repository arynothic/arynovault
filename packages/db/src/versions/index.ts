import type { FileVersion, VersionHistory, VersionListQuery } from "@cloudvault/shared";
import type { Database } from "../database";
import { requireDriveAccess } from "../drive/access";
import { DriveError } from "../drive/cursor";
import { requireItem, type DriveSql } from "../drive/items";
import { appendDriveActivity, lockDriveOwner } from "../drive/mutations";

export class VersionError extends Error {
  constructor(readonly code: "VERSION_CURRENT" | "VERSION_IN_USE" | "VERSION_STORAGE_ERROR", message: string) {
    super(message);
  }
}

export type VersionRow = Omit<FileVersion, "sizeBytes" | "createdAt"> & {
  sizeBytes: bigint;
  createdAt: Date;
  objectKey: string;
  thumbnailKey: string | null;
  previewKey: string | null;
};

export interface VersionDeletion {
  id: string;
  ownerId: string;
  objectKey: string;
  thumbnailKey: string | null;
  previewKey: string | null;
  purgedAt: Date | null;
}

export function presentVersion(row: VersionRow): FileVersion {
  return {
    id: row.id, fileId: row.fileId, versionNumber: row.versionNumber, current: row.current, sizeBytes: row.sizeBytes.toString(),
    mimeType: row.mimeType, etag: row.etag, sha256: row.sha256, expectedSha256: row.expectedSha256, uploaderId: row.uploaderId,
    changeNote: row.changeNote, restoredFromVersionId: row.restoredFromVersionId, processingStatus: row.processingStatus,
    processingError: row.processingError, metadata: row.metadata,
    createdAt: row.createdAt.toISOString(),
  };
}

async function requireFile(sql: DriveSql, ownerId: string, fileId: string) {
  const file = await requireItem(sql, ownerId, fileId);
  if (file.kind !== "file") throw new DriveError("NOT_FOUND", "This file could not be found.");
  return file;
}

function versionColumns(sql: DriveSql) {
  return sql`
    v.id, v.file_id AS "fileId", v.version_number AS "versionNumber", COALESCE(d.current_version_id = v.id, false) AS current,
    v.size_bytes AS "sizeBytes", v.mime_type AS "mimeType", v.etag, v.sha256, v.expected_sha256 AS "expectedSha256",
    v.uploader_id AS "uploaderId", v.change_note AS "changeNote", v.restored_from_version_id AS "restoredFromVersionId",
    v.processing_status AS "processingStatus", v.processing_error AS "processingError", v.metadata,
    v.created_at AS "createdAt", v.object_key AS "objectKey",
    v.thumbnail_key AS "thumbnailKey", v.preview_key AS "previewKey"
  `;
}

export async function requireVersion(sql: DriveSql, ownerId: string, fileId: string, versionId?: string): Promise<VersionRow> {
  const [version] = await sql<VersionRow[]>`
    SELECT ${versionColumns(sql)} FROM file_versions v
    JOIN drive_items d ON d.owner_id = v.owner_id AND d.id = v.file_id
    WHERE v.owner_id = ${ownerId} AND v.file_id = ${fileId}
      AND ${versionId === undefined ? sql`v.id = d.current_version_id` : sql`v.id = ${versionId}`}
  `;
  if (!version) throw new DriveError("NOT_FOUND", "This version could not be found.");
  return version;
}

function deletionColumns(sql: DriveSql) {
  return sql`version_id AS id, owner_id AS "ownerId", object_key AS "objectKey", thumbnail_key AS "thumbnailKey",
    preview_key AS "previewKey", purged_at AS "purgedAt"`;
}

export function createVersionRepository(database: Database) {
  /** Record object reclamation atomically with logical deletion and settlement. */
  async function deleteVersion(sql: DriveSql, ownerId: string, file: Awaited<ReturnType<typeof requireFile>>, versionId: string,
    source: "owner" | "retention") {
    const [previous] = await sql<VersionDeletion[]>`
      SELECT ${deletionColumns(sql)} FROM version_deletions
      WHERE version_id = ${versionId} AND owner_id = ${ownerId} AND file_id = ${file.id}
    `;
    if (previous) return previous;
    const version = await requireVersion(sql, ownerId, file.id, versionId);
    if (version.current) throw new VersionError("VERSION_CURRENT", "The current version cannot be deleted.");
    const [pin] = await sql`
      SELECT id FROM upload_sessions WHERE owner_id = ${ownerId} AND restore_source_id = ${versionId}
      AND state NOT IN ('completed', 'aborted') LIMIT 1
    `;
    if (pin) throw new VersionError("VERSION_IN_USE", "Finish or cancel the restore that uses this version.");

    const [record] = await sql<VersionDeletion[]>`
      INSERT INTO version_deletions (version_id, owner_id, file_id, object_key, thumbnail_key, preview_key)
      VALUES (${version.id}, ${ownerId}, ${file.id}, ${version.objectKey}, ${version.thumbnailKey}, ${version.previewKey})
      RETURNING ${deletionColumns(sql)}
    `;
    if (!record) throw new Error("The version deletion could not be recorded.");
    await sql`DELETE FROM file_versions WHERE id = ${versionId} AND owner_id = ${ownerId} AND file_id = ${file.id}`;
    await sql`UPDATE users SET used_bytes = used_bytes - ${version.sizeBytes} WHERE id = ${ownerId}`;
    await appendDriveActivity(sql, ownerId, source === "owner" ? ownerId : null, file, "version_deleted", {
      versionId, versionNumber: version.versionNumber, source,
    });
    return record;
  }

  return {
    get(actorId: string, fileId: string, versionId?: string, required: "viewer" | "editor" = "viewer") {
      return database.begin("isolation level repeatable read read only", async (sql) => {
        const { ownerId } = await requireDriveAccess(sql, actorId, fileId, required);
        const file = await requireFile(sql, ownerId, fileId);
        return { name: file.name, version: await requireVersion(sql, ownerId, fileId, versionId) };
      });
    },
    list(actorId: string, fileId: string, { limit, before }: VersionListQuery): Promise<VersionHistory> {
      return database.begin("isolation level repeatable read read only", async (sql) => {
        const { ownerId } = await requireDriveAccess(sql, actorId, fileId);
        await requireFile(sql, ownerId, fileId);
        const [totals] = await sql<{ currentVersionId: string | null; currentBytes: string; historyBytes: string }[]>`
          SELECT d.current_version_id AS "currentVersionId",
            COALESCE(sum(v.size_bytes) FILTER (WHERE v.id = d.current_version_id), 0)::text AS "currentBytes",
            COALESCE(sum(v.size_bytes) FILTER (WHERE v.id IS DISTINCT FROM d.current_version_id), 0)::text AS "historyBytes"
          FROM drive_items d LEFT JOIN file_versions v ON v.file_id = d.id AND v.owner_id = d.owner_id
          WHERE d.id = ${fileId} AND d.owner_id = ${ownerId} GROUP BY d.current_version_id
        `;
        const rows = await sql<VersionRow[]>`
          SELECT ${versionColumns(sql)} FROM file_versions v
          JOIN drive_items d ON d.id = v.file_id AND d.owner_id = v.owner_id
          WHERE v.owner_id = ${ownerId} AND v.file_id = ${fileId}
          ${before === undefined ? sql`` : sql`AND v.version_number < ${before}`}
          ORDER BY v.version_number DESC LIMIT ${limit + 1}
        `;
        const items = rows.slice(0, limit).map(presentVersion);
        return {
          items, nextBefore: rows.length > limit ? items.at(-1)?.versionNumber ?? null : null,
          currentVersionId: totals?.currentVersionId ?? null, currentBytes: totals?.currentBytes ?? "0",
          historyBytes: totals?.historyBytes ?? "0",
        };
      });
    },
    /** Hide an old version and settle its bytes before asynchronously retryable object cleanup. */
    delete(ownerId: string, fileId: string, versionId: string): Promise<VersionDeletion> {
      return database.begin(async (sql) => {
        await requireDriveAccess(sql, ownerId, fileId, "owner");
        await lockDriveOwner(sql, ownerId);
        return deleteVersion(sql, ownerId, await requireFile(sql, ownerId, fileId), versionId, "owner");
      });
    },
    pruningCandidates(days: number, keep: number, limit: number) {
      return database<{ ownerId: string; fileId: string; id: string }[]>`
        SELECT v.id, v.owner_id AS "ownerId", v.file_id AS "fileId"
        FROM file_versions v JOIN drive_items d ON d.id = v.file_id
        WHERE v.id IS DISTINCT FROM d.current_version_id AND d.trashed_at IS NULL
          AND v.created_at < clock_timestamp() - (${days}::double precision * interval '1 day')
          AND EXISTS (SELECT 1 FROM file_versions newer WHERE newer.file_id = v.file_id AND newer.version_number > v.version_number
            OFFSET ${keep - 1})
          AND NOT EXISTS (SELECT 1 FROM upload_sessions s WHERE s.restore_source_id = v.id AND s.state NOT IN ('completed', 'aborted'))
          AND NOT EXISTS (SELECT 1 FROM cloudvault_drive_lineage(d.owner_id, d.id) WHERE trashed_at IS NOT NULL)
        ORDER BY v.created_at, v.id LIMIT ${limit}
      `;
    },
    prune(ownerId: string, fileId: string, id: string, days: number, keep: number) {
      return database.begin(async (sql) => {
        await lockDriveOwner(sql, ownerId);
        const [eligible] = await sql`
          SELECT v.id FROM file_versions v JOIN drive_items d ON d.id = v.file_id
          WHERE v.owner_id = ${ownerId} AND v.file_id = ${fileId} AND v.id = ${id} AND v.id IS DISTINCT FROM d.current_version_id
            AND v.created_at < clock_timestamp() - (${days}::double precision * interval '1 day')
            AND EXISTS (SELECT 1 FROM file_versions newer WHERE newer.file_id = v.file_id AND newer.version_number > v.version_number
              OFFSET ${keep - 1})
            AND NOT EXISTS (SELECT 1 FROM upload_sessions s WHERE s.restore_source_id = v.id AND s.state NOT IN ('completed', 'aborted'))
            AND NOT EXISTS (SELECT 1 FROM cloudvault_drive_lineage(d.owner_id, d.id) WHERE trashed_at IS NOT NULL)
        `;
        return eligible ? deleteVersion(sql, ownerId, await requireFile(sql, ownerId, fileId), id, "retention") : null;
      });
    },
    pending(limit: number) {
      return database<VersionDeletion[]>`
        SELECT ${deletionColumns(database)} FROM version_deletions
        WHERE purged_at IS NULL ORDER BY created_at, version_id LIMIT ${limit}
      `;
    },
  };
}

export type VersionRepository = ReturnType<typeof createVersionRepository>;
