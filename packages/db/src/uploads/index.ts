import type { UploadedPart, UploadInitInput, UploadPartInput } from "@cloudvault/shared";
import { requireDriveAccess } from "../drive/access";
import { DriveError } from "../drive/cursor";
import { VersionError } from "../versions";
import type { Database } from "../database";
import type { DriveSql } from "../drive/items";
import { lockDriveOwner } from "../drive/mutations";
import {
  expectedPartSize, requireActiveUpload, uploadColumns, UploadError, type UploadRow,
} from "./model";
import { publishUpload, releaseUploadReservation, requirePublishableTarget, validateUploadTarget } from "./settle";

interface Reservation {
  id: string;
  objectKey(ownerId: string): string;
  fingerprint: string;
  chunkSize: number;
  partCount: number;
  ttlSeconds: number;
  maxActive: number;
  restoreSourceId?: string;
}

type Purpose = "upload" | "restore";

function purposeFilter(sql: DriveSql, purpose: Purpose) {
  return purpose === "restore" ? sql`restore_source_id IS NOT NULL` : sql`restore_source_id IS NULL`;
}

async function getOwned(sql: DriveSql, actorId: string, id: string, purpose: Purpose, lock = false): Promise<UploadRow> {
  const [session] = await sql<UploadRow[]>`
    SELECT ${uploadColumns(sql)} FROM upload_sessions WHERE id = ${id}
      AND (owner_id = ${actorId} OR actor_id = ${actorId}) AND ${purposeFilter(sql, purpose)}
      ${lock ? sql`FOR UPDATE` : sql``}
  `;
  if (!session) throw new UploadError("NOT_FOUND", "This upload could not be found.");
  if (actorId !== session.ownerId) await validateUploadTarget(sql, session);
  return session;
}

async function inTransaction<T>(sql: Database, operation: () => Promise<T>): Promise<T> {
  await sql`BEGIN`;
  try {
    const result = await operation();
    await sql`COMMIT`;
    return result;
  } catch (error) {
    await sql`ROLLBACK`;
    throw error;
  }
}

function controlOperations(sql: Database, session: UploadRow, purpose: Purpose) {
  const { id, ownerId } = session;

  return {
    async activate(multipartId: string | null): Promise<UploadRow> {
      const [active] = await sql<UploadRow[]>`
        UPDATE upload_sessions SET multipart_id = ${multipartId}, state = 'active'
        WHERE id = ${id} AND owner_id = ${ownerId} AND state = 'initializing'
        RETURNING ${uploadColumns(sql)}
      `;
      if (!active) throw new UploadError("UPLOAD_STATE_CONFLICT", "This upload can no longer start.");
      return active;
    },
    async beginCompletion(): Promise<void> {
      await inTransaction(sql, async () => {
        await lockDriveOwner(sql, ownerId);
        const current = await getOwned(sql, ownerId, id, purpose, true);
        if (current.state === "active") requireActiveUpload(current);
        else if (current.state !== "completing") {
          throw new UploadError("UPLOAD_STATE_CONFLICT", "This upload cannot complete.");
        }
        await requirePublishableTarget(sql, current);
        await sql`UPDATE upload_sessions SET state = 'completing' WHERE id = ${id} AND owner_id = ${ownerId}`;
      });
    },
    async reopen(): Promise<void> {
      await sql`UPDATE upload_sessions SET state = 'active' WHERE id = ${id} AND owner_id = ${ownerId} AND state = 'completing'`;
    },
    async beginAbort(): Promise<void> {
      const [marked] = await sql`
        UPDATE upload_sessions SET state = 'aborting'
        WHERE id = ${id} AND owner_id = ${ownerId} AND state NOT IN ('aborted', 'completed')
        RETURNING id
      `;
      if (!marked) throw new UploadError("UPLOAD_STATE_CONFLICT", "This upload cannot be canceled.");
    },
    /** A provider snapshot replaces provisional acknowledgments and retains matching client checksum claims. */
    async reconcile(parts: UploadedPart[]): Promise<void> {
      await inTransaction(sql, async () => {
        await getOwned(sql, ownerId, id, purpose, true);
        const snapshot = sql.json(parts.map(({ partNumber, etag, size }) => ({ part: partNumber, etag, size })));
        await sql`
          DELETE FROM upload_parts p WHERE p.upload_id = ${id} AND NOT EXISTS (
            SELECT 1 FROM jsonb_to_recordset(${snapshot}) AS observed(part integer) WHERE observed.part = p.part_number
          )
        `;
        await sql`
          INSERT INTO upload_parts (upload_id, part_number, etag, size_bytes, verified_at)
          SELECT ${id}, part, etag, size, clock_timestamp()
          FROM jsonb_to_recordset(${snapshot}) AS observed(part integer, etag text, size bigint)
          ON CONFLICT (upload_id, part_number) DO UPDATE SET
            claimed_sha256 = CASE WHEN upload_parts.etag = excluded.etag THEN upload_parts.claimed_sha256 ELSE NULL END,
            etag = excluded.etag, size_bytes = excluded.size_bytes, verified_at = excluded.verified_at
        `;
      });
    },
    publish: (etag: string) => inTransaction(sql, () => publishUpload(sql, session, etag)),
    finishAbort: () => inTransaction(sql, () => releaseUploadReservation(sql, session)),
  };
}

export function createUploadRepository(database: Database, purpose: Purpose = "upload") {
  return {
    async reserve(actorId: string, request: UploadInitInput, reservation: Reservation): Promise<UploadRow> {
      if ((purpose === "restore") !== (reservation.restoreSourceId !== undefined)) {
        throw new Error("Invalid reservation purpose.");
      }
      return database.begin(async (sql) => {
        const target = request.fileId ?? request.parentId;
        const ownerId = target === null ? actorId : (await requireDriveAccess(sql, actorId, target, "editor")).ownerId;
        const owner = await lockDriveOwner(sql, ownerId);
        await validateUploadTarget(sql, { ownerId, actorId, existingFileId: request.fileId ?? null, parentId: request.parentId });
        const [existing] = await sql<UploadRow[]>`
          SELECT ${uploadColumns(sql)} FROM upload_sessions WHERE actor_id = ${actorId} AND request_id = ${request.requestId}
        `;
        if (existing) {
          if (existing.ownerId !== ownerId || existing.requestFingerprint !== reservation.fingerprint || existing.restoreSourceId !== (reservation.restoreSourceId ?? null)) {
            throw new UploadError("UPLOAD_REQUEST_CONFLICT", "This request ID belongs to a different upload.");
          }
          return existing;
        }

        const expected = BigInt(request.size);
        if (expected > owner.quotaBytes - owner.usedBytes - owner.reservedBytes) {
          throw new UploadError("QUOTA_EXCEEDED", "This upload exceeds the available storage quota.");
        }
        const [pending] = await sql<{ count: number }[]>`
          SELECT count(*)::integer AS count FROM upload_sessions
          WHERE owner_id = ${ownerId} AND state NOT IN ('completed', 'aborted')
        `;
        if ((pending?.count ?? 0) >= reservation.maxActive) {
          throw new UploadError("UPLOAD_BUSY", "Complete or cancel an existing upload first.");
        }
        if (reservation.restoreSourceId !== undefined) {
          const [source] = await sql<{ size: bigint; current: boolean }[]>`
            SELECT v.size_bytes AS size, d.current_version_id = v.id AS current
            FROM file_versions v JOIN drive_items d ON d.id = v.file_id AND d.owner_id = v.owner_id
            WHERE v.id = ${reservation.restoreSourceId} AND v.file_id = ${request.fileId ?? null} AND v.owner_id = ${ownerId}
          `;
          if (!source || source.size !== expected) throw new DriveError("NOT_FOUND", "This version could not be found.");
          if (source.current) throw new VersionError("VERSION_CURRENT", "This version is already current.");
        }

        const [session] = await sql<UploadRow[]>`
          INSERT INTO upload_sessions (id, owner_id, actor_id, request_id, request_fingerprint, parent_id, existing_file_id,
            name, mime_type, expected_size, chunk_size, part_count, expected_sha256, change_note, object_key, expires_at, restore_source_id)
          VALUES (${reservation.id}, ${ownerId}, ${actorId}, ${request.requestId}, ${reservation.fingerprint}, ${request.parentId},
            ${request.fileId ?? null}, ${request.name}, ${request.mimeType}, ${expected}, ${reservation.chunkSize}, ${reservation.partCount},
            ${request.sha256 ?? null}, ${request.changeNote ?? null}, ${reservation.objectKey(ownerId)},
            clock_timestamp() + make_interval(secs => ${reservation.ttlSeconds}), ${reservation.restoreSourceId ?? null})
          ON CONFLICT (actor_id, request_id) DO NOTHING
          RETURNING ${uploadColumns(sql)}
        `;
        // A replay into this drive is checked under its row lock. A competing reservation in another drive can still claim the key.
        if (!session) throw new UploadError("UPLOAD_REQUEST_CONFLICT", "This request ID belongs to a different upload.");
        await sql`UPDATE users SET reserved_bytes = reserved_bytes + ${expected} WHERE id = ${ownerId}`;
        return session;
      });
    },
    get: (ownerId: string, id: string) => getOwned(database, ownerId, id, purpose),
    async findRequest(actorId: string, requestId: string) {
      const [session] = await database<{ id: string }[]>`
        SELECT id FROM upload_sessions WHERE actor_id = ${actorId} AND request_id = ${requestId}
          AND ${purposeFilter(database, purpose)}
      `;
      return session ? getOwned(database, actorId, session.id, purpose) : undefined;
    },
    async verifiedParts(id: string): Promise<UploadedPart[]> {
      const rows = await database<{ partNumber: number; etag: string; size: bigint }[]>`
        SELECT part_number AS "partNumber", etag, size_bytes AS size FROM upload_parts
        WHERE upload_id = ${id} AND verified_at IS NOT NULL ORDER BY part_number
      `;
      return rows.map(({ size, ...part }) => ({ ...part, size: Number(size) }));
    },
    async acknowledge(ownerId: string, id: string, partNumber: number, part: UploadPartInput): Promise<void> {
      await database.begin(async (sql) => {
        const session = await getOwned(sql, ownerId, id, purpose, true);
        requireActiveUpload(session);
        if (part.size !== expectedPartSize(session, partNumber)) {
          throw new UploadError("INVALID_UPLOAD_PART", "The reported part does not match the configured byte range.");
        }
        await sql`
          INSERT INTO upload_parts (upload_id, part_number, etag, size_bytes, claimed_sha256)
          VALUES (${id}, ${partNumber}, ${part.etag}, ${part.size}, ${part.sha256 ?? null})
          ON CONFLICT (upload_id, part_number) DO UPDATE SET
            claimed_sha256 = COALESCE(excluded.claimed_sha256,
              CASE WHEN upload_parts.etag = excluded.etag THEN upload_parts.claimed_sha256 END),
            verified_at = CASE WHEN upload_parts.etag = excluded.etag THEN upload_parts.verified_at END,
            etag = excluded.etag, size_bytes = excluded.size_bytes
        `;
      });
    },
    /** Pin one backend session for provider control, while holding SQL row locks only for short transactions. */
    async control<T>(ownerId: string, id: string, operation: (
      session: UploadRow, control: ReturnType<typeof controlOperations>,
    ) => Promise<T>): Promise<T> {
      await getOwned(database, ownerId, id, purpose);
      const sql = await database.reserve();
      try {
        const [lease] = await sql<{ locked: boolean }[]>`
          SELECT pg_try_advisory_lock(hashtextextended(${id}::text, 417031)) AS locked
        `;
        if (!lease?.locked) throw new UploadError("UPLOAD_BUSY", "Another request is updating this upload. Try again.");
        try {
          const session = await getOwned(sql, ownerId, id, purpose);
          return await operation(session, controlOperations(sql, session, purpose));
        } finally {
          await sql`SELECT pg_advisory_unlock(hashtextextended(${id}::text, 417031))`;
        }
      } finally {
        sql.release();
      }
    },
    expired(limit: number) {
      return database<{ id: string; ownerId: string }[]>`
        SELECT id, owner_id AS "ownerId" FROM upload_sessions
        WHERE ${purposeFilter(database, purpose)} AND expires_at <= clock_timestamp() AND state NOT IN ('completed', 'aborted')
        ORDER BY expires_at, id LIMIT ${limit}
      `;
    },
  };
}

export type UploadRepository = ReturnType<typeof createUploadRepository>;
export { expectedPartSize, requireActiveUpload, uploadResult, UploadError, type UploadRow } from "./model";
