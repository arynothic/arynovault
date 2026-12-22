import type { ActivityEvent, CopyFolderInput, CreateFolderInput, UpdateDriveItemInput } from "@cloudvault/shared";
import type { TransactionSql } from "postgres";
import type { Database } from "../database";
import { DriveError } from "./cursor";
import { itemColumns, lineage, presentDriveItem, requireFolder, requireItem, type DriveRow, type DriveSql } from "./items";

type Tx = TransactionSql<{ bigint: bigint }>;
type ItemRef = Pick<DriveRow, "id" | "name">;

export async function appendDriveActivity(
  sql: DriveSql,
  ownerId: string,
  actorId: string,
  item: ItemRef,
  action: ActivityEvent["action"],
  details: ActivityEvent["details"] = {},
) {
  await sql`
    INSERT INTO drive_activity (owner_id, actor_id, item_id, item_name, action, details)
    VALUES (${ownerId}, ${actorId}, ${item.id}, ${item.name}, ${action}, ${sql.json(details)})
  `;
}

/** All topology and quota writers take this lock before reading or changing drive state. */
export async function lockDriveOwner(sql: DriveSql, ownerId: string) {
  const [owner] = await sql<{ quotaBytes: bigint; usedBytes: bigint; reservedBytes: bigint }[]>`
    SELECT quota_bytes AS "quotaBytes", used_bytes AS "usedBytes", reserved_bytes AS "reservedBytes"
    FROM users WHERE id = ${ownerId} FOR UPDATE
  `;
  if (!owner) throw new DriveError("NOT_FOUND", "This drive could not be found.");
  return owner;
}

async function withDriveLock<T>(database: Database, ownerId: string, operation: (sql: Tx) => Promise<T>) {
  return database.begin(async (sql) => {
    await lockDriveOwner(sql, ownerId);
    return operation(sql);
  });
}

function stored(row: DriveRow | undefined): DriveRow {
  if (!row) throw new DriveError("NOT_FOUND", "This drive item could not be found.");
  return row;
}

async function assertAncestorsVisible(sql: Tx, ownerId: string, id: string) {
  const ancestry = await lineage(sql, ownerId, id);
  if (ancestry.some((row) => row.depth > 0 && row.trashedAt !== null)) {
    throw new DriveError("PARENT_IN_TRASH", "Restore the parent folder first.");
  }
}

function subtree(sql: Tx, ownerId: string, id: string, live: boolean) {
  return sql`
    WITH RECURSIVE subtree AS (
      SELECT d.id, d.kind FROM drive_items d WHERE d.owner_id = ${ownerId} AND d.id = ${id}
      UNION ALL
      SELECT child.id, child.kind
      FROM subtree parent
      JOIN drive_items child ON child.owner_id = ${ownerId} AND child.parent_id = parent.id
      ${live ? sql`WHERE child.trashed_at IS NULL` : sql``}
    )
  `;
}

async function requireFolderTree(sql: Tx, ownerId: string, item: DriveRow, live: boolean) {
  if (item.kind !== "folder") throw new DriveError("FOLDER_HAS_FILES", "This operation requires a folder-only tree.");
  const [row] = await sql<{ hasFiles: boolean }[]>`
    ${subtree(sql, ownerId, item.id, live)}
    SELECT EXISTS (SELECT 1 FROM subtree WHERE kind = 'file') AS "hasFiles"
  `;
  if (row?.hasFiles) throw new DriveError("FOLDER_HAS_FILES", "This operation requires a folder-only tree.");
}

export function createDriveMutations(database: Database) {
  return {
    createFolder(ownerId: string, { name, parentId }: CreateFolderInput) {
      return withDriveLock(database, ownerId, async (sql) => {
        await requireFolder(sql, ownerId, parentId);
        const [row] = await sql<DriveRow[]>`
          INSERT INTO drive_items AS d (owner_id, parent_id, kind, name)
          VALUES (${ownerId}, ${parentId}, 'folder', ${name})
          RETURNING ${itemColumns(sql)}
        `;
        const created = stored(row);
        await appendDriveActivity(sql, ownerId, ownerId, created, "folder_created", { parentId });
        return presentDriveItem(created);
      });
    },
    update(ownerId: string, id: string, patch: UpdateDriveItemInput) {
      return withDriveLock(database, ownerId, async (sql) => {
        const previous = await requireItem(sql, ownerId, id);
        const parentId = patch.parentId === undefined ? previous.parentId : patch.parentId;
        const name = patch.name ?? previous.name;
        const starred = patch.starred ?? previous.starred;
        const moved = parentId !== previous.parentId;

        if (!moved && name === previous.name && starred === previous.starred) return presentDriveItem(previous);
        if (moved && parentId !== null) {
          await requireFolder(sql, ownerId, parentId);
          if ((await lineage(sql, ownerId, parentId)).some((ancestor) => ancestor.id === id)) {
            throw new DriveError("MOVE_CYCLE", "Choose a destination outside this folder and its descendants.");
          }
        }

        const [row] = await sql<DriveRow[]>`
          UPDATE drive_items d SET name = ${name}, parent_id = ${parentId}, updated_at = now(),
            starred_at = CASE WHEN ${starred} THEN COALESCE(d.starred_at, now()) ELSE NULL END
          WHERE d.owner_id = ${ownerId} AND d.id = ${id}
          RETURNING ${itemColumns(sql)}
        `;
        const updated = stored(row);
        if (name !== previous.name) {
          await appendDriveActivity(sql, ownerId, ownerId, updated, "item_renamed", { previousName: previous.name });
        }
        if (moved) {
          await appendDriveActivity(sql, ownerId, ownerId, updated, "item_moved", { previousParentId: previous.parentId, parentId });
        }
        if (starred !== previous.starred) {
          await appendDriveActivity(sql, ownerId, ownerId, updated, starred ? "item_starred" : "item_unstarred");
        }
        return presentDriveItem(updated);
      });
    },
    trash(ownerId: string, id: string) {
      return withDriveLock(database, ownerId, async (sql) => {
        const item = await requireItem(sql, ownerId, id, false);
        if (item.trashedAt !== null) return;
        await assertAncestorsVisible(sql, ownerId, id);
        await sql`UPDATE drive_items SET trashed_at = now(), updated_at = now() WHERE owner_id = ${ownerId} AND id = ${id}`;
        await appendDriveActivity(sql, ownerId, ownerId, item, "item_trashed", { parentId: item.parentId });
      });
    },
    restore(ownerId: string, id: string) {
      return withDriveLock(database, ownerId, async (sql) => {
        const item = await requireItem(sql, ownerId, id, false);
        await assertAncestorsVisible(sql, ownerId, id);
        if (item.trashedAt === null) return presentDriveItem(item);
        const [row] = await sql<DriveRow[]>`
          UPDATE drive_items d SET trashed_at = NULL, updated_at = now()
          WHERE d.owner_id = ${ownerId} AND d.id = ${id}
          RETURNING ${itemColumns(sql)}
        `;
        const restored = stored(row);
        await appendDriveActivity(sql, ownerId, ownerId, restored, "item_restored", { parentId: restored.parentId });
        return presentDriveItem(restored);
      });
    },
    copyFolder(ownerId: string, id: string, { name, parentId }: CopyFolderInput) {
      return withDriveLock(database, ownerId, async (sql) => {
        const source = await requireItem(sql, ownerId, id);
        await requireFolder(sql, ownerId, parentId);
        await requireFolderTree(sql, ownerId, source, true);

        const copyId = crypto.randomUUID();
        const [result] = await sql<{ count: number }[]>`
          WITH RECURSIVE copies AS (
            SELECT d.id AS source_id, ${copyId}::uuid AS id, ${parentId}::uuid AS parent_id, ${name ?? source.name}::text AS name
            FROM drive_items d WHERE d.owner_id = ${ownerId} AND d.id = ${id}
            UNION ALL
            SELECT child.id, gen_random_uuid(), parent.id, child.name
            FROM copies parent
            JOIN drive_items child ON child.owner_id = ${ownerId} AND child.parent_id = parent.source_id
            WHERE child.trashed_at IS NULL
          ), inserted AS (
            INSERT INTO drive_items (id, owner_id, parent_id, kind, name)
            SELECT copy.id, ${ownerId}, copy.parent_id, 'folder', copy.name FROM copies copy
            RETURNING id
          )
          SELECT count(*)::integer AS count FROM inserted
        `;
        const copy = await requireItem(sql, ownerId, copyId);
        await appendDriveActivity(sql, ownerId, ownerId, copy, "folder_copied", { sourceId: id, count: result?.count ?? 1 });
        return presentDriveItem(copy);
      });
    },
    purgeFolder(ownerId: string, id: string) {
      return withDriveLock(database, ownerId, async (sql) => {
        const folder = await requireItem(sql, ownerId, id, false);
        if (folder.trashedAt === null) throw new DriveError("ITEM_NOT_TRASHED", "Move the folder to Trash first.");
        await assertAncestorsVisible(sql, ownerId, id);
        await requireFolderTree(sql, ownerId, folder, false);

        const [result] = await sql<{ count: number }[]>`
          ${subtree(sql, ownerId, id, false)}, removed AS (
            DELETE FROM drive_items d USING subtree s WHERE d.owner_id = ${ownerId} AND d.id = s.id
            RETURNING d.id
          )
          SELECT count(*)::integer AS count FROM removed
        `;
        await appendDriveActivity(sql, ownerId, ownerId, folder, "folder_purged", { count: result?.count ?? 1 });
      });
    },
  };
}
