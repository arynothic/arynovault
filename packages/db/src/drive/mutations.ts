import type { ActivityEvent, CopyFolderInput, CreateFolderInput, DriveRole, UpdateDriveItemInput } from "@cloudvault/shared";
import type { TransactionSql } from "postgres";
import type { Database } from "../database";
import { requireDriveAccess, type DriveAccess } from "./access";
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

/** Serialize drive writes without blocking the foreign-key checks that record collaborator identities. */
export async function lockDriveOwner(sql: DriveSql, ownerId: string) {
  const [owner] = await sql<{ quotaBytes: bigint; usedBytes: bigint; reservedBytes: bigint }[]>`
    SELECT quota_bytes AS "quotaBytes", used_bytes AS "usedBytes", reserved_bytes AS "reservedBytes"
    FROM users WHERE id = ${ownerId} FOR NO KEY UPDATE
  `;
  if (!owner) throw new DriveError("NOT_FOUND", "This drive could not be found.");
  return owner;
}

async function withDriveLock<T>(
  database: Database, actorId: string, targetId: string | null, required: DriveRole, live: boolean,
  operation: (sql: Tx, access: DriveAccess) => Promise<T>,
) {
  return database.begin(async (sql) => {
    const access = targetId === null
      ? { ownerId: actorId, role: "owner" as const, rootId: null }
      : await requireDriveAccess(sql, actorId, targetId, required, live);
    await lockDriveOwner(sql, access.ownerId);
    const current = targetId === null ? access : await requireDriveAccess(sql, actorId, targetId, required, live);
    return operation(sql, current);
  });
}

async function requireDestination(sql: Tx, actorId: string, ownerId: string, parentId: string | null) {
  if (parentId === null && actorId !== ownerId) {
    throw new DriveError("FORBIDDEN", "A collaborator cannot move items to another drive's root.");
  }
  if (parentId !== null) {
    const destination = await requireDriveAccess(sql, actorId, parentId, "editor");
    if (destination.ownerId !== ownerId) throw new DriveError("FORBIDDEN", "Choose a folder in the same drive.");
  }
  await requireFolder(sql, ownerId, parentId);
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
    createFolder(actorId: string, { name, parentId }: CreateFolderInput) {
      return withDriveLock(database, actorId, parentId, "editor", true, async (sql, { ownerId, role }) => {
        await requireFolder(sql, ownerId, parentId);
        const [row] = await sql<DriveRow[]>`
          INSERT INTO drive_items AS d (owner_id, parent_id, kind, name)
          VALUES (${ownerId}, ${parentId}, 'folder', ${name})
          RETURNING ${itemColumns(sql, actorId)}
        `;
        const created = stored(row);
        await appendDriveActivity(sql, ownerId, actorId, created, "folder_created", { parentId });
        return presentDriveItem(created, role);
      });
    },
    update(actorId: string, id: string, patch: UpdateDriveItemInput) {
      const required = patch.name === undefined && patch.parentId === undefined ? "viewer" : "editor";
      return withDriveLock(database, actorId, id, required, true, async (sql, { ownerId, role, rootId }) => {
        const previous = await requireItem(sql, ownerId, id, true, actorId);
        const parentId = patch.parentId === undefined ? previous.parentId : patch.parentId;
        const name = patch.name ?? previous.name;
        const starred = patch.starred ?? previous.starred;
        const moved = parentId !== previous.parentId;

        if (!moved && name === previous.name && starred === previous.starred) return presentDriveItem(previous, role, rootId);
        if (moved) {
          if (actorId !== ownerId) await requireDestination(sql, actorId, ownerId, previous.parentId);
          await requireDestination(sql, actorId, ownerId, parentId);
          if (parentId !== null && (await lineage(sql, ownerId, parentId)).some((ancestor) => ancestor.id === id)) {
            throw new DriveError("MOVE_CYCLE", "Choose a destination outside this folder and its descendants.");
          }
        }

        if (name !== previous.name || moved) {
          await sql`
            UPDATE drive_items SET name = ${name}, parent_id = ${parentId}, updated_at = clock_timestamp()
            WHERE owner_id = ${ownerId} AND id = ${id}
          `;
        }
        const updated = { id, name };
        if (name !== previous.name) {
          await appendDriveActivity(sql, ownerId, actorId, updated, "item_renamed", { previousName: previous.name });
        }
        if (moved) {
          await appendDriveActivity(sql, ownerId, actorId, updated, "item_moved", { previousParentId: previous.parentId, parentId });
        }
        if (starred !== previous.starred) {
          if (starred) await sql`INSERT INTO drive_stars (user_id, item_id) VALUES (${actorId}, ${id}) ON CONFLICT DO NOTHING`;
          else await sql`DELETE FROM drive_stars WHERE user_id = ${actorId} AND item_id = ${id}`;
          if (actorId === ownerId) {
            await appendDriveActivity(sql, ownerId, actorId, updated, starred ? "item_starred" : "item_unstarred");
          }
        }
        const current = await requireDriveAccess(sql, actorId, id);
        return presentDriveItem(await requireItem(sql, ownerId, id, true, actorId), current.role, current.rootId);
      });
    },
    trash(actorId: string, id: string) {
      return withDriveLock(database, actorId, id, "editor", false, async (sql, { ownerId }) => {
        const item = await requireItem(sql, ownerId, id, false);
        if (item.trashedAt !== null) return;
        await assertAncestorsVisible(sql, ownerId, id);
        await sql`UPDATE drive_items SET trashed_at = now(), updated_at = now() WHERE owner_id = ${ownerId} AND id = ${id}`;
        await appendDriveActivity(sql, ownerId, actorId, item, "item_trashed", { parentId: item.parentId });
      });
    },
    restore(actorId: string, id: string) {
      return withDriveLock(database, actorId, id, "editor", false, async (sql, { ownerId, role, rootId }) => {
        const item = await requireItem(sql, ownerId, id, false, actorId);
        await assertAncestorsVisible(sql, ownerId, id);
        if (item.trashedAt === null) return presentDriveItem(item, role, rootId);
        const [row] = await sql<DriveRow[]>`
          UPDATE drive_items d SET trashed_at = NULL, updated_at = now()
          WHERE d.owner_id = ${ownerId} AND d.id = ${id}
          RETURNING ${itemColumns(sql, actorId)}
        `;
        const restored = stored(row);
        await appendDriveActivity(sql, ownerId, actorId, restored, "item_restored", { parentId: restored.parentId });
        return presentDriveItem(restored, role, rootId);
      });
    },
    copyFolder(actorId: string, id: string, { name, parentId }: CopyFolderInput) {
      return withDriveLock(database, actorId, id, "editor", true, async (sql, { ownerId }) => {
        const source = await requireItem(sql, ownerId, id);
        await requireDestination(sql, actorId, ownerId, parentId);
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
        await appendDriveActivity(sql, ownerId, actorId, copy, "folder_copied", { sourceId: id, count: result?.count ?? 1 });
        return presentDriveItem(copy, (await requireDriveAccess(sql, actorId, copy.id)).role);
      });
    },
    purgeFolder(actorId: string, id: string) {
      return withDriveLock(database, actorId, id, "owner", false, async (sql, { ownerId }) => {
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
        await appendDriveActivity(sql, ownerId, actorId, folder, "folder_purged", { count: result?.count ?? 1 });
      });
    },
  };
}
