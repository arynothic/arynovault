import type { Database } from "../database";
import { requireDriveAccess } from "../drive/access";
import { DriveError } from "../drive/cursor";
import { hiddenByAncestor, lineage, requireItem, type DriveSql } from "../drive/items";
import { appendDriveActivity, lockDriveOwner } from "../drive/mutations";
import { UploadError } from "../uploads/model";

function tree(sql: DriveSql, ownerId: string, rootId: string) {
  return sql`
    WITH RECURSIVE doomed AS (
      SELECT id FROM drive_items WHERE owner_id = ${ownerId} AND id = ${rootId}
      UNION ALL
      SELECT d.id FROM drive_items d JOIN doomed p ON d.parent_id = p.id WHERE d.owner_id = ${ownerId}
    )
  `;
}

export function createMaintenanceRepository(database: Database) {
  return {
    trashCandidates(days: number, limit: number) {
      return database<{ id: string; ownerId: string }[]>`
        SELECT d.id, d.owner_id AS "ownerId" FROM drive_items d
        WHERE d.trashed_at <= clock_timestamp() - make_interval(days => ${days}) AND NOT ${hiddenByAncestor(database)}
        ORDER BY d.trashed_at, d.id LIMIT ${limit}
      `;
    },
    /** Defer active transfers to the reaper. Detach current pointers and record every payload before removing metadata. */
    purgeTrash(ownerId: string, rootId: string, days: number | null) {
      return database.begin(async (sql) => {
        if (days === null) await requireDriveAccess(sql, ownerId, rootId, "owner", false);
        await lockDriveOwner(sql, ownerId);
        const [eligible] = await sql`
          SELECT d.id FROM drive_items d WHERE d.owner_id = ${ownerId} AND d.id = ${rootId}
            ${days === null ? sql`` : sql`
              AND d.trashed_at <= clock_timestamp() - make_interval(days => ${days}) AND NOT ${hiddenByAncestor(sql)}`}
        `;
        if (!eligible) {
          if (days === null) throw new DriveError("NOT_FOUND", "This drive item could not be found.");
          return "skipped" as const;
        }
        const root = await requireItem(sql, ownerId, rootId, false);
        if (days === null) {
          if (root.trashedAt === null) throw new DriveError("ITEM_NOT_TRASHED", "Move this item to Trash first.");
          if ((await lineage(sql, ownerId, rootId)).some((ancestor) => ancestor.depth > 0 && ancestor.trashedAt !== null)) {
            throw new DriveError("PARENT_IN_TRASH", "Purge or restore the parent first.");
          }
        }

        const [active] = await sql`
          ${tree(sql, ownerId, rootId)}
          SELECT 1 FROM upload_sessions s WHERE s.owner_id = ${ownerId} AND s.state NOT IN ('completed', 'aborted')
            AND (s.parent_id IN (SELECT id FROM doomed) OR s.existing_file_id IN (SELECT id FROM doomed)) LIMIT 1
        `;
        if (active) {
          if (days === null) throw new UploadError("UPLOAD_STATE_CONFLICT", "Cancel active uploads or restores in this location before purging.");
          return "deferred" as const;
        }
        await sql`
          ${tree(sql, ownerId, rootId)}
          INSERT INTO version_deletions (version_id, owner_id, file_id, object_key, thumbnail_key, preview_key)
          SELECT v.id, v.owner_id, v.file_id, v.object_key, v.thumbnail_key, v.preview_key
          FROM file_versions v JOIN doomed d ON d.id = v.file_id WHERE v.owner_id = ${ownerId}
        `;
        await sql`
          ${tree(sql, ownerId, rootId)}
          UPDATE drive_items SET current_version_id = NULL WHERE id IN (SELECT id FROM doomed) AND current_version_id IS NOT NULL
        `;
        const [removed] = await sql<{ bytes: bigint }[]>`
          ${tree(sql, ownerId, rootId)}, versions AS (
            DELETE FROM file_versions WHERE owner_id = ${ownerId} AND file_id IN (SELECT id FROM doomed) RETURNING size_bytes
          ) SELECT COALESCE(SUM(size_bytes), 0)::bigint AS bytes FROM versions
        `;
        const items = await sql`
          ${tree(sql, ownerId, rootId)} DELETE FROM drive_items WHERE id IN (SELECT id FROM doomed)
        `;
        await sql`UPDATE users SET used_bytes = used_bytes - ${removed?.bytes ?? 0n} WHERE id = ${ownerId}`;
        const action = days === null && root.kind === "folder" ? "folder_purged" : "item_purged";
        await appendDriveActivity(sql, ownerId, days === null ? ownerId : null, root, action, {
          count: items.count, source: days === null ? "owner" : "retention",
        });
        return "purged" as const;
      });
    },
    owners(after: string | null, limit: number) {
      return database<{ id: string }[]>`
        SELECT id FROM users ${after === null ? database`` : database`WHERE id > ${after}`} ORDER BY id LIMIT ${limit}
      `;
    },
    async reconcileQuota(ownerId: string) {
      return database.begin(async (sql) => {
        const owner = await lockDriveOwner(sql, ownerId);
        const [totals] = await sql<{ used: bigint; reserved: bigint }[]>`
          SELECT
            (SELECT COALESCE(SUM(size_bytes), 0)::bigint FROM file_versions WHERE owner_id = ${ownerId}) AS used,
            (SELECT COALESCE(SUM(expected_size), 0)::bigint FROM upload_sessions
              WHERE owner_id = ${ownerId} AND state NOT IN ('completed', 'aborted')) AS reserved
        `;
        if (!totals) throw new Error("Could not compute quota totals.");
        if (totals.used + totals.reserved > owner.quotaBytes) return "over_quota" as const;
        if (totals.used === owner.usedBytes && totals.reserved === owner.reservedBytes) return "consistent" as const;
        await sql`UPDATE users SET used_bytes = ${totals.used}, reserved_bytes = ${totals.reserved} WHERE id = ${ownerId}`;
        return "repaired" as const;
      });
    },
  };
}
