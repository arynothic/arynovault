import type { Database } from "../database";
import { createMaintenanceRepository } from "../work/maintenance";
import { createDriveReads } from "./items";
import { createDriveMutations } from "./mutations";

export { DriveError } from "./cursor";

export function createDriveRepository(database: Database) {
  const maintenance = createMaintenanceRepository(database);
  return {
    ...createDriveReads(database), ...createDriveMutations(database),
    purge: (ownerId: string, itemId: string) => maintenance.purgeTrash(ownerId, itemId, null),
  };
}

export type DriveRepository = ReturnType<typeof createDriveRepository>;
