import type { Database } from "../database";
import type { DriveSql } from "../drive/items";

export interface ProcessingVersion {
  id: string;
  ownerId: string;
  key: string;
  etag: string;
  bytes: bigint;
  mimeType: string;
  expectedSha256: string | null;
  sha256: string | null;
  status: "pending" | "ready" | "failed";
}

export type ExtractedMetadata = Record<string, string | number | boolean>;

/** Use a separate advisory lock namespace from multipart transfers. No database transaction spans object I/O. */
export async function withVersionLease<T>(database: Database, id: string, operation: (sql: Database) => Promise<T>): Promise<T> {
  const sql = await database.reserve();
  try {
    const [lease] = await sql<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(hashtextextended(${id}, 417032)) AS locked`;
    if (!lease?.locked) throw new Error("Version processing is busy.");
    try {
      return await operation(sql);
    } finally {
      await sql`SELECT pg_advisory_unlock(hashtextextended(${id}, 417032))`;
    }
  } finally {
    sql.release();
  }
}

export async function processingVersion(sql: DriveSql, id: string): Promise<ProcessingVersion | undefined> {
  const [version] = await sql<ProcessingVersion[]>`
    SELECT id, owner_id AS "ownerId", object_key AS key, etag, size_bytes AS bytes, mime_type AS "mimeType",
      expected_sha256 AS "expectedSha256", sha256, processing_status AS status FROM file_versions WHERE id = ${id}
  `;
  return version;
}

export async function completeMetadata(sql: DriveSql, id: string, digest: string, metadata: ExtractedMetadata,
  status: "pending" | "ready" | "failed") {
  const [updated] = await sql`
    UPDATE file_versions SET sha256 = ${digest}, metadata = ${sql.json(metadata)}, processing_status = ${status},
      processing_error = ${status === "failed" ? "integrity_mismatch" : null}
    WHERE id = ${id} AND processing_status = 'pending' RETURNING id
  `;
  return Boolean(updated);
}

export async function completeThumbnail(sql: DriveSql, id: string, key: string | null, metadata: ExtractedMetadata) {
  await sql`
    UPDATE file_versions SET thumbnail_key = ${key}, metadata = metadata || ${sql.json(metadata)}, processing_status = 'ready'
    WHERE id = ${id} AND processing_status = 'pending' AND sha256 IS NOT NULL
  `;
}

export async function failProcessing(sql: DriveSql, id: string) {
  await sql`
    UPDATE file_versions SET processing_status = 'failed', processing_error = 'processing_failed'
    WHERE id = ${id} AND processing_status = 'pending'
  `;
}

/** Each dispatcher claims a small batch. A crash before commit is replayed using the same queue ID. */
export async function dispatchOutbox(database: Database, publish: (id: string, replay: boolean) => Promise<unknown>, limit = 16): Promise<number> {
  return database.begin(async (sql) => {
    const rows = await sql<{ id: string; replay: boolean }[]>`
      SELECT o.version_id AS id, o.dispatched_at IS NOT NULL AS replay FROM upload_outbox o JOIN file_versions v ON v.id = o.version_id
      WHERE v.processing_status = 'pending' AND
        (o.dispatched_at IS NULL OR o.dispatched_at < clock_timestamp() - interval '15 minutes')
      ORDER BY o.dispatched_at NULLS FIRST, o.created_at, o.version_id LIMIT ${limit} FOR UPDATE OF o SKIP LOCKED
    `;
    for (const { id, replay } of rows) await publish(id, replay);
    if (rows.length) {
      await sql`UPDATE upload_outbox SET dispatched_at = clock_timestamp() WHERE version_id IN ${sql(rows.map(({ id }) => id))}`;
    }
    return rows.length;
  });
}
