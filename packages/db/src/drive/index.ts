import type { Database } from "../database";
import { createDriveReads } from "./items";
import { createDriveMutations } from "./mutations";

export { DriveError } from "./cursor";

export function createDriveRepository(database: Database) {
  return { ...createDriveReads(database), ...createDriveMutations(database) };
}

export type DriveRepository = ReturnType<typeof createDriveRepository>;
