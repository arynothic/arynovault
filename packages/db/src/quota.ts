import type { QuotaBreakdown } from "@cloudvault/shared";
import type { Database } from "./database";
import { DriveError } from "./drive/cursor";
import { hiddenByAncestor } from "./drive/items";

export function createQuotaRepository(database: Database) {
  return {
    get(ownerId: string): Promise<QuotaBreakdown> {
      return database.begin("isolation level repeatable read read only", async (sql) => {
        const [owner] = await sql<{ quota: bigint; used: bigint; reserved: bigint }[]>`
          SELECT quota_bytes AS quota, used_bytes AS used, reserved_bytes AS reserved FROM users WHERE id = ${ownerId}
        `;
        if (!owner) throw new DriveError("NOT_FOUND", "This drive could not be found.");

        const categories: QuotaBreakdown["categories"] = { image: "0", video: "0", document: "0", audio: "0", archive: "0", other: "0" };
        const rows = await sql<{ category: keyof typeof categories; current: string; history: string; trash: string }[]>`
          SELECT d.category,
            COALESCE(SUM(v.size_bytes) FILTER (WHERE v.id = d.current_version_id), 0)::text AS current,
            COALESCE(SUM(v.size_bytes) FILTER (WHERE v.id IS DISTINCT FROM d.current_version_id), 0)::text AS history,
            COALESCE(SUM(v.size_bytes) FILTER (WHERE d.trashed_at IS NOT NULL OR ${hiddenByAncestor(sql)}), 0)::text AS trash
          FROM file_versions v JOIN drive_items d ON d.owner_id = v.owner_id AND d.id = v.file_id
          WHERE v.owner_id = ${ownerId} GROUP BY d.category
        `;
        let current = 0n, history = 0n, trash = 0n;
        for (const row of rows) {
          categories[row.category] = row.current;
          current += BigInt(row.current);
          history += BigInt(row.history);
          trash += BigInt(row.trash);
        }
        return {
          quotaBytes: owner.quota.toString(), usedBytes: owner.used.toString(), reservedBytes: owner.reserved.toString(),
          availableBytes: (owner.quota - owner.used - owner.reserved).toString(),
          currentBytes: current.toString(), historyBytes: history.toString(), trashBytes: trash.toString(), categories,
        };
      });
    },
  };
}

export type QuotaRepository = ReturnType<typeof createQuotaRepository>;
