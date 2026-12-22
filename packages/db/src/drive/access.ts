import type { DriveRole } from "@cloudvault/shared";
import { DriveError } from "./cursor";
import type { DriveSql } from "./items";

export interface DriveAccess {
  ownerId: string;
  role: DriveRole;
  rootId: string | null;
}

const privileges: Record<DriveRole, number> = { viewer: 1, editor: 2, owner: 3 };

export function allowsDriveRole(role: DriveRole, required: DriveRole): boolean {
  return privileges[role] >= privileges[required];
}

/** Check the stored grant and owner-scoped Trash visibility in the same database snapshot. */
export async function requireDriveAccess(
  sql: DriveSql,
  actorId: string,
  itemId: string,
  required: DriveRole = "viewer",
  live = true,
): Promise<DriveAccess> {
  const [access] = await sql<DriveAccess[]>`
    SELECT permission.owner_id AS "ownerId", permission.role, permission.root_id AS "rootId"
    FROM cloudvault_drive_access(${actorId}, ${itemId}) permission
    ${live ? sql`WHERE NOT EXISTS (
      SELECT 1 FROM cloudvault_drive_lineage(permission.owner_id, ${itemId}) ancestor
      WHERE ancestor.trashed_at IS NOT NULL
    )` : sql``}
  `;
  if (!access) throw new DriveError("NOT_FOUND", "This drive item could not be found.");
  if (!allowsDriveRole(access.role, required)) throw new DriveError("FORBIDDEN", "You do not have permission for this action.");
  return access;
}
