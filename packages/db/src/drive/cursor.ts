import { createHash } from "node:crypto";
import type { CursorPage, DriveListQuery, ErrorCode } from "@cloudvault/shared";

type DriveErrorCode = Extract<ErrorCode,
  "NOT_FOUND" | "FORBIDDEN" | "INVALID_CURSOR" | "MOVE_CYCLE" | "PARENT_IN_TRASH" | "ITEM_NOT_TRASHED" | "FOLDER_HAS_FILES">;

export class DriveError extends Error {
  constructor(readonly code: DriveErrorCode, message: string) {
    super(message);
  }
}

type Sort = NonNullable<DriveListQuery["sort"]>;
type CursorKey = { key: string; id: string };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const timestamp = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$/;

export function cursorScope(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
}

function validKey(sort: Sort, key: string): boolean {
  if (sort === "size") return /^(0|[1-9]\d{0,18})$/.test(key) && BigInt(key) <= 9223372036854775807n;
  if (sort === "updated") {
    if (!timestamp.test(key) || key.startsWith("0000")) return false;
    const milliseconds = key.slice(0, 23) + "Z";
    const date = new Date(milliseconds);
    return Number.isFinite(date.getTime()) && date.toISOString() === milliseconds;
  }
  return Buffer.byteLength(key) <= 1024 && !key.includes("\0");
}

export function decodeCursor(value: string | undefined, scope: string, sort: Sort): CursorKey | undefined {
  if (value === undefined) return undefined;
  try {
    const bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") === value) {
      const cursor: unknown = JSON.parse(bytes.toString("utf8"));
      if (
        cursor !== null && typeof cursor === "object"
        && "version" in cursor && cursor.version === 1
        && "scope" in cursor && cursor.scope === scope
        && "id" in cursor && typeof cursor.id === "string" && uuid.test(cursor.id)
        && "key" in cursor && typeof cursor.key === "string" && validKey(sort, cursor.key)
      ) return { id: cursor.id, key: cursor.key };
    }
  } catch {
    // Invalid or mismatched cursors follow the same public error contract.
  }
  throw new DriveError("INVALID_CURSOR", "Start a new page sequence for these filters.");
}

/** The final visible row, rather than the extra lookahead row, anchors the next page. */
export function cursorPage<Row extends { id: string; cursorKey: string }, Item>(
  rows: Row[],
  limit: number,
  scope: string,
  present: (row: Row) => Item,
): CursorPage<Item> {
  const visible = rows.slice(0, limit);
  const last = rows.length > limit ? visible.at(-1) : undefined;
  return {
    items: visible.map(present),
    nextCursor: last
      ? Buffer.from(JSON.stringify({ version: 1, scope, id: last.id, key: last.cursorKey })).toString("base64url")
      : null,
  };
}
