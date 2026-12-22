import { createMaintenanceRepository, createUploadRepository, createVersionRepository, dispatchOutbox, type Database } from "@cloudvault/db";
import { createUploadCleanup, purgeVersion, UnrecoverableError, type EnqueueProcessing, type ScheduledJob } from "@cloudvault/jobs";
import type { MultipartStorage } from "@cloudvault/storage";

export interface MaintenanceSettings {
  batchSize: number;
  trashDays: number;
  pruneDays: number;
  keepVersions: number;
  pruneDryRun: boolean;
}

export function createMaintenanceProcessor(database: Database, storage: MultipartStorage,
  progress: { clear(id: string): Promise<void> }, enqueue: EnqueueProcessing, settings: MaintenanceSettings) {
  const repository = createMaintenanceRepository(database);
  const uploads = createUploadCleanup(createUploadRepository(database), storage, progress);
  const restores = createUploadCleanup(createUploadRepository(database, "restore"), storage, progress);
  const versions = createVersionRepository(database);
  const { batchSize, trashDays, pruneDays, keepVersions, pruneDryRun } = settings;

  /** Attempt the whole batch so one provider failure never prevents unrelated deletions. */
  async function collectObjects() {
    let purged = 0;
    const failedIds: string[] = [];
    for (const record of await versions.pending(batchSize)) {
      try {
        await purgeVersion(database, storage, record);
        purged++;
      } catch {
        failedIds.push(record.id);
      }
    }
    return { purged, failedIds };
  }

  return async ({ name }: Pick<ScheduledJob, "name">) => {
    switch (name) {
      case "outbox-dispatch":
        return { dispatched: await dispatchOutbox(database, (id, replay) => enqueue("metadata-extraction", id, replay)) };
      case "stale-upload-reaper": {
        const uploadResults = await uploads.reapExpired(batchSize);
        const restoreResults = await restores.reapExpired(batchSize);
        const failed = [...uploadResults.failed, ...restoreResults.failed];
        if (failed.length) throw new Error(`Retrying expired reservations: ${failed.join(", ")}`);
        return { aborted: uploadResults.aborted + restoreResults.aborted };
      }
      case "trash-garbage-collector": {
        const records = await repository.trashCandidates(trashDays, batchSize);
        const outcomes = { purged: 0, skipped: 0, deferred: 0 };
        const failedIds: string[] = [];
        for (const { ownerId, id } of records) {
          try {
            outcomes[await repository.purgeTrash(ownerId, id, trashDays)]++;
          } catch {
            failedIds.push(id);
          }
        }
        const objects = await collectObjects();
        failedIds.push(...objects.failedIds);
        if (failedIds.length) throw new Error(`Retrying garbage collection: ${failedIds.join(", ")}`);
        return { ...outcomes, objects: objects.purged };
      }
      case "quota-reconciliation": {
        const counts = { repaired: 0, consistent: 0, over_quota: 0 };
        let after: string | null = null;
        for (;;) {
          const owners = await repository.owners(after, batchSize);
          for (const { id } of owners) counts[await repository.reconcileQuota(id)]++;
          const last = owners.at(-1);
          if (!last || owners.length < batchSize) return counts;
          after = last.id;
        }
      }
      case "version-pruning": {
        if (pruneDays === 0) return { candidates: 0, removed: 0, dryRun: pruneDryRun };
        const candidates = await versions.pruningCandidates(pruneDays, keepVersions, batchSize);
        if (pruneDryRun) return { candidates: candidates.length, removed: 0, dryRun: true };
        let removed = 0;
        const failedIds: string[] = [];
        for (const { ownerId, fileId, id } of candidates) {
          try {
            if (await versions.prune(ownerId, fileId, id, pruneDays, keepVersions)) removed++;
          } catch {
            failedIds.push(id);
          }
        }
        if (failedIds.length) throw new Error(`Retrying version pruning: ${failedIds.join(", ")}`);
        return { candidates: candidates.length, removed, dryRun: false };
      }
      default:
        throw new UnrecoverableError("Unknown maintenance job.");
    }
  };
}
