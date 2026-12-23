import type { ActivityEvent, Breadcrumb, DriveItem, DriveListQuery, DrivePageQuery, DriveRole, DriveSearchQuery, ItemActivityEvent } from "@cloudvault/shared";
import type { TransactionSql } from "postgres";
import type { Database } from "../database";
import { requireDriveAccess } from "./access";
import { cursorPage, cursorScope, decodeCursor, DriveError } from "./cursor";

export type DriveSql = Database | TransactionSql<{ bigint: bigint }>;

export type DriveRow = Omit<DriveItem, "permission" | "sizeBytes" | "createdAt" | "updatedAt" | "trashedAt"> & {
  sizeBytes: bigint | null;
  createdAt: Date;
  updatedAt: Date;
  trashedAt: Date | null;
};
type ItemListRow = DriveRow & { cursorKey: string; permission: DriveRole; sharedRootId: string | null };
type ActivityRow = Omit<ActivityEvent, "occurredAt"> & { occurredAt: Date; cursorKey: string };
type LineageRow = Breadcrumb & { trashedAt: Date | null; depth: number };
type Scan = Pick<DriveListQuery, "limit" | "cursor" | "order" | "sort" | "type"> & {
  view: DriveListQuery["view"] | "search";
  parentId?: string | undefined;
  q?: string;
};

export function itemColumns(sql: DriveSql, actorId?: string) {
  return sql`
    d.id, d.owner_id AS "ownerId", d.parent_id AS "parentId", d.name, d.kind, d.category AS "type", d.mime_type AS "mimeType",
    d.size_bytes AS "sizeBytes", EXISTS (
      SELECT 1 FROM drive_stars star WHERE star.item_id = d.id AND star.user_id = ${actorId === undefined ? sql`d.owner_id` : sql`${actorId}`}
    ) AS starred,
    d.created_at AS "createdAt", d.updated_at AS "updatedAt", d.trashed_at AS "trashedAt"
  `;
}

export function presentDriveItem(row: DriveRow, permission: DriveRole = "owner", sharedRootId: string | null = null): DriveItem {
  const { id, ownerId, parentId, name, kind, type, mimeType, sizeBytes, starred, createdAt, updatedAt, trashedAt } = row;
  return {
    id, ownerId, parentId: sharedRootId === id ? null : parentId, name, kind, type, mimeType, starred, permission,
    sizeBytes: sizeBytes?.toString() ?? null,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    trashedAt: trashedAt?.toISOString() ?? null,
  };
}

export function lineage(sql: DriveSql, ownerId: string, id: string) {
  return sql<LineageRow[]>`
    SELECT id, name, kind, trashed_at AS "trashedAt", depth
    FROM cloudvault_drive_lineage(${ownerId}, ${id}) ORDER BY depth
  `;
}

export function hiddenByAncestor(sql: DriveSql) {
  return sql`EXISTS (
    SELECT 1 FROM cloudvault_drive_lineage(d.owner_id, d.id) ancestor
    WHERE ancestor.depth > 0 AND ancestor.trashed_at IS NOT NULL
  )`;
}

export async function requireItem(sql: DriveSql, ownerId: string, id: string, live = true, actorId?: string): Promise<DriveRow> {
  const [item] = await sql<DriveRow[]>`
    SELECT ${itemColumns(sql, actorId)} FROM drive_items d WHERE d.owner_id = ${ownerId} AND d.id = ${id}
    ${live ? sql`AND d.trashed_at IS NULL AND NOT ${hiddenByAncestor(sql)}` : sql``}
  `;
  if (!item) throw new DriveError("NOT_FOUND", "This drive item could not be found.");
  return item;
}

export async function requireFolder(sql: DriveSql, ownerId: string, id: string | null): Promise<void> {
  if (id === null) return;
  const item = await requireItem(sql, ownerId, id);
  if (item.kind !== "folder") throw new DriveError("NOT_FOUND", "This folder could not be found.");
}

async function scanItems(sql: DriveSql, actorId: string, query: Scan, folderOwnerId = actorId) {
  const { view, limit, type, q } = query;
  const parentId = query.parentId ?? null;
  const sort = query.sort ?? (view === "folder" ? "name" : "updated");
  const order = query.order ?? (sort === "updated" ? "desc" : "asc");
  const scope = cursorScope([actorId, folderOwnerId, view, parentId, type, q, sort, order]);
  const cursor = decodeCursor(query.cursor, scope, sort);
  const keys = {
    name: sql`lower(d.name) COLLATE "C"`,
    size: sql`COALESCE(d.size_bytes, 0)`,
    type: sql`d.category`,
    updated: sql`d.updated_at`,
  };
  const key = keys[sort];
  const direction = order === "asc" ? sql`ASC` : sql`DESC`;
  const operator = order === "asc" ? sql`>` : sql`<`;
  const value = sort === "updated"
    ? sql`to_char(d.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
    : sql`(${key})::text`;

  // Bind timestamps as text so the driver does not round their microseconds through a JavaScript Date.
  const bound = cursor
    ? sql`AND (${key}, d.id) ${operator} (${
        sort === "size" ? sql`${cursor.key}::bigint`
          : sort === "updated" ? sql`${cursor.key}::text::timestamptz`
            : sql`${cursor.key}::text`
      }, ${cursor.id}::uuid)`
    : sql``;

  const parent = parentId === null ? sql`d.parent_id IS NULL` : sql`d.parent_id = ${parentId}`;
  const pattern = q === undefined ? undefined : `%${q.replace(/[!%_]/g, "!$&")}%`;
  const allAccessible = view === "search" || view === "recent" || view === "starred";
  const shared = allAccessible ? sql`
    WITH RECURSIVE reachable AS (
      SELECT d.id, d.owner_id FROM drive_permissions permission JOIN drive_items d ON d.id = permission.item_id
      WHERE permission.user_id = ${actorId} AND d.trashed_at IS NULL AND NOT ${hiddenByAncestor(sql)}
      UNION
      SELECT child.id, child.owner_id FROM reachable parent JOIN drive_items child
        ON child.owner_id = parent.owner_id AND child.parent_id = parent.id
      WHERE child.trashed_at IS NULL
    )
  ` : sql``;
  const scopeFilter = view === "folder" ? sql`d.owner_id = ${folderOwnerId} AND ${parent}`
    : view === "trash" ? sql`d.owner_id = ${actorId}`
      : view === "shared" ? sql`d.id IN (SELECT item_id FROM drive_permissions WHERE user_id = ${actorId})
          AND d.id = (SELECT root_id FROM cloudvault_drive_access(${actorId}, d.id))`
        : sql`(d.owner_id = ${actorId} OR d.id IN (SELECT id FROM reachable))`;

  // A validated direct parent proves ancestor visibility for its live children in this snapshot.
  const rows = await sql<ItemListRow[]>`
    ${shared}
    SELECT ${itemColumns(sql, actorId)}, ${value} AS "cursorKey", COALESCE(access.role, 'owner') AS permission,
      access.root_id AS "sharedRootId"
    FROM (
      SELECT d.* FROM drive_items d
      WHERE ${scopeFilter}
        AND ${view === "trash" ? sql`d.trashed_at IS NOT NULL` : sql`d.trashed_at IS NULL`}
        ${view === "folder" ? sql`` : allAccessible
          ? sql`AND (d.owner_id <> ${actorId} OR NOT ${hiddenByAncestor(sql)})`
          : sql`AND NOT ${hiddenByAncestor(sql)}`}
        ${view === "starred" ? sql`AND EXISTS (SELECT 1 FROM drive_stars s WHERE s.user_id = ${actorId} AND s.item_id = d.id)` : sql``}
        ${type === undefined ? sql`` : sql`AND d.category = ${type}`}
        ${pattern === undefined ? sql`` : sql`AND lower(d.name) LIKE lower(${pattern}) ESCAPE '!'`}
        ${bound}
      ORDER BY ${key} ${direction}, d.id ${direction}
      LIMIT ${limit + 1}
    ) d
    LEFT JOIN LATERAL (
      SELECT role, root_id FROM cloudvault_drive_access(${actorId}, d.id) WHERE d.owner_id <> ${actorId}
    ) access ON true
    WHERE d.owner_id = ${actorId} OR access.role IS NOT NULL
    ORDER BY ${key} ${direction}, d.id ${direction}
  `;
  return cursorPage(rows, limit, scope, (row) => presentDriveItem(row, row.permission, row.sharedRootId));
}

const visibleItemActions: ActivityEvent["action"][] = [
  "folder_created", "folder_copied", "file_uploaded", "version_uploaded", "version_restored", "version_deleted",
  "item_renamed", "item_moved", "item_restored", "item_trashed",
];

async function readActivity(sql: DriveSql, ownerId: string, actorId: string, { cursor: value, limit }: DrivePageQuery, itemId?: string) {
  const scope = cursorScope(itemId === undefined ? [ownerId, "activity"] : [actorId, ownerId, itemId, "activity"]);
  const cursor = decodeCursor(value, scope, "updated");
  const bound = cursor
    ? sql`AND (occurred_at, id) < (${cursor.key}::text::timestamptz, ${cursor.id}::uuid)`
    : sql``;
  const item = itemId === undefined ? sql`` : sql`AND item_id = ${itemId} AND action IN ${sql(visibleItemActions)}`;
  const rows = await sql<ActivityRow[]>`
    SELECT id, actor_id AS "actorId", item_id AS "itemId", item_name AS "itemName", action, details,
      occurred_at AS "occurredAt",
      to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorKey"
    FROM drive_activity WHERE owner_id = ${ownerId} ${item} ${bound}
    ORDER BY occurred_at DESC, id DESC LIMIT ${limit + 1}
  `;
  return cursorPage(rows, limit, scope, ({ id, actorId, itemId, itemName, action, details, occurredAt }) => ({
    id, actorId, itemId, itemName, action, details, occurredAt: occurredAt.toISOString(),
  }));
}

export function createDriveReads(database: Database) {
  return {
    get(actorId: string, id: string) {
      return database.begin("isolation level repeatable read read only", async (sql) => {
        const access = await requireDriveAccess(sql, actorId, id);
        const row = await requireItem(sql, access.ownerId, id, true, actorId);
        return presentDriveItem(row, access.role, access.rootId);
      });
    },
    breadcrumbs(actorId: string, id: string): Promise<Breadcrumb[]> {
      return database.begin("isolation level repeatable read read only", async (sql) => {
        const access = await requireDriveAccess(sql, actorId, id);
        const rows = await lineage(sql, access.ownerId, id);
        const root = rows.findIndex((row) => row.id === access.rootId);
        const visible = root < 0 ? rows : rows.slice(0, root + 1);
        return visible.reverse().map(({ id, name, kind }) => ({ id, name, kind }));
      });
    },
    list(actorId: string, query: DriveListQuery) {
      const { parentId } = query;
      if (query.view !== "folder" || parentId === undefined) return scanItems(database, actorId, query);
      return database.begin("isolation level repeatable read read only", async (sql) => {
        const access = await requireDriveAccess(sql, actorId, parentId);
        await requireFolder(sql, access.ownerId, parentId);
        return scanItems(sql, actorId, query, access.ownerId);
      });
    },
    search(ownerId: string, query: DriveSearchQuery) {
      return scanItems(database, ownerId, { ...query, view: "search" });
    },
    activity: (ownerId: string, query: DrivePageQuery) => readActivity(database, ownerId, ownerId, query),
    itemActivity(actorId: string, itemId: string, query: DrivePageQuery) {
      return database.begin("isolation level repeatable read read only", async (sql) => {
        const access = await requireDriveAccess(sql, actorId, itemId);
        const page = await readActivity(sql, access.ownerId, actorId, query, itemId);
        const items: ItemActivityEvent[] = page.items.map((event) => ({
          id: event.id, action: event.action, occurredAt: event.occurredAt,
          actor: event.actorId === actorId ? "you" : event.actorId === null ? "system" : "member",
          versionNumber: typeof event.details.versionNumber === "number" ? event.details.versionNumber : null,
        }));
        return { items, nextCursor: page.nextCursor };
      });
    },
  };
}
