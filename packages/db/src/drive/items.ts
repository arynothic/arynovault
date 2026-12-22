import type { ActivityEvent, Breadcrumb, DriveItem, DriveListQuery, DrivePageQuery, DriveSearchQuery } from "@cloudvault/shared";
import type { TransactionSql } from "postgres";
import type { Database } from "../database";
import { cursorPage, cursorScope, decodeCursor, DriveError } from "./cursor";

export type DriveSql = Database | TransactionSql<{ bigint: bigint }>;

export type DriveRow = Omit<DriveItem, "sizeBytes" | "createdAt" | "updatedAt" | "trashedAt"> & {
  sizeBytes: bigint | null;
  createdAt: Date;
  updatedAt: Date;
  trashedAt: Date | null;
};
type ItemListRow = DriveRow & { cursorKey: string };
type ActivityRow = Omit<ActivityEvent, "occurredAt"> & { occurredAt: Date; cursorKey: string };
type LineageRow = Breadcrumb & { trashedAt: Date | null; depth: number };
type Scan = Pick<DriveListQuery, "limit" | "cursor" | "order" | "sort" | "type"> & {
  view: DriveListQuery["view"] | "search";
  parentId?: string | undefined;
  q?: string;
};

export function itemColumns(sql: DriveSql) {
  return sql`
    d.id, d.parent_id AS "parentId", d.name, d.kind, d.category AS "type", d.mime_type AS "mimeType",
    d.size_bytes AS "sizeBytes", d.starred_at IS NOT NULL AS "starred",
    d.created_at AS "createdAt", d.updated_at AS "updatedAt", d.trashed_at AS "trashedAt"
  `;
}

export function presentDriveItem(row: DriveRow): DriveItem {
  const { id, parentId, name, kind, type, mimeType, sizeBytes, starred, createdAt, updatedAt, trashedAt } = row;
  return {
    id, parentId, name, kind, type, mimeType, starred,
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

export function hiddenByAncestor(sql: DriveSql, ownerId: string) {
  return sql`EXISTS (
    SELECT 1 FROM cloudvault_drive_lineage(${ownerId}, d.id) ancestor
    WHERE ancestor.depth > 0 AND ancestor.trashed_at IS NOT NULL
  )`;
}

export async function requireItem(sql: DriveSql, ownerId: string, id: string, live = true): Promise<DriveRow> {
  const [item] = await sql<DriveRow[]>`
    SELECT ${itemColumns(sql)} FROM drive_items d WHERE d.owner_id = ${ownerId} AND d.id = ${id}
    ${live ? sql`AND d.trashed_at IS NULL AND NOT ${hiddenByAncestor(sql, ownerId)}` : sql``}
  `;
  if (!item) throw new DriveError("NOT_FOUND", "This drive item could not be found.");
  return item;
}

export async function requireFolder(sql: DriveSql, ownerId: string, id: string | null): Promise<void> {
  if (id === null) return;
  const item = await requireItem(sql, ownerId, id);
  if (item.kind !== "folder") throw new DriveError("NOT_FOUND", "This folder could not be found.");
}

async function scanItems(sql: DriveSql, ownerId: string, query: Scan) {
  const { view, limit, type, q } = query;
  const parentId = query.parentId ?? null;
  const sort = query.sort ?? (view === "folder" ? "name" : "updated");
  const order = query.order ?? (sort === "updated" ? "desc" : "asc");
  const scope = cursorScope([ownerId, view, parentId, type, q, sort, order]);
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
  // A validated direct parent proves ancestor visibility for its live children in this snapshot.
  const rows = await sql<ItemListRow[]>`
    SELECT ${itemColumns(sql)}, ${value} AS "cursorKey"
    FROM drive_items d
    WHERE d.owner_id = ${ownerId}
      AND ${view === "trash" ? sql`d.trashed_at IS NOT NULL` : sql`d.trashed_at IS NULL`}
      AND ${view === "folder" ? parent : sql`NOT ${hiddenByAncestor(sql, ownerId)}`}
      ${view === "starred" ? sql`AND d.starred_at IS NOT NULL` : sql``}
      ${type === undefined ? sql`` : sql`AND d.category = ${type}`}
      ${pattern === undefined ? sql`` : sql`AND lower(d.name) LIKE lower(${pattern}) ESCAPE '!'`}
      ${bound}
    ORDER BY ${key} ${direction}, d.id ${direction}
    LIMIT ${limit + 1}
  `;
  return cursorPage(rows, limit, scope, presentDriveItem);
}

export function createDriveReads(database: Database) {
  return {
    async get(ownerId: string, id: string) {
      return presentDriveItem(await requireItem(database, ownerId, id));
    },
    async breadcrumbs(ownerId: string, id: string): Promise<Breadcrumb[]> {
      const rows = await lineage(database, ownerId, id);
      if (rows.length === 0 || rows.some((row) => row.trashedAt !== null)) {
        throw new DriveError("NOT_FOUND", "This drive item could not be found.");
      }
      return rows.reverse().map(({ id, name, kind }) => ({ id, name, kind }));
    },
    list(ownerId: string, query: DriveListQuery) {
      if (query.view !== "folder" || query.parentId === undefined) return scanItems(database, ownerId, query);
      return database.begin("isolation level repeatable read read only", async (sql) => {
        await requireFolder(sql, ownerId, query.parentId ?? null);
        return scanItems(sql, ownerId, query);
      });
    },
    search(ownerId: string, query: DriveSearchQuery) {
      return scanItems(database, ownerId, { ...query, view: "search" });
    },
    async activity(ownerId: string, { cursor: value, limit }: DrivePageQuery) {
      const scope = cursorScope([ownerId, "activity"]);
      const cursor = decodeCursor(value, scope, "updated");
      const bound = cursor
        ? database`AND (occurred_at, id) < (${cursor.key}::text::timestamptz, ${cursor.id}::uuid)`
        : database``;
      const rows = await database<ActivityRow[]>`
        SELECT id, actor_id AS "actorId", item_id AS "itemId", item_name AS "itemName", action, details,
          occurred_at AS "occurredAt",
          to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorKey"
        FROM drive_activity WHERE owner_id = ${ownerId} ${bound}
        ORDER BY occurred_at DESC, id DESC LIMIT ${limit + 1}
      `;
      return cursorPage(rows, limit, scope, ({ id, actorId, itemId, itemName, action, details, occurredAt }) => ({
        id, actorId, itemId, itemName, action, details, occurredAt: occurredAt.toISOString(),
      }));
    },
  };
}
