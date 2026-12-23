import { expect, test } from "bun:test";
import { createDatabase, databaseUrl } from "../src/database";
import { migrate } from "../src/migrate";
import { seedDemo } from "../src/seed";

test.skipIf(process.env.CLOUDVAULT_INTEGRATION !== "1")("PostgreSQL serializes migrations, seeds once, and enforces tree constraints", async () => {
  const url = databaseUrl(process.env.DATABASE_URL);
  const schema = `cloudvault_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = createDatabase(url.href);
  url.searchParams.set("search_path", schema);
  const database = createDatabase(url.href);

  try {
    await admin`CREATE SCHEMA ${admin(schema)}`;
    const result = await Promise.all([migrate(database), migrate(database)]);
    expect(result.filter((applied) => applied.length > 0)).toEqual([[
      "0001_core.sql", "0002_drive.sql", "0003_uploads.sql", "0004_versions.sql", "0005_sharing.sql", "0006_workers.sql", "0007_item_activity.sql",
    ]]);
    expect(await migrate(database)).toEqual([]);

    await seedDemo(database, "local-fixture-password", 1073741824n);
    await seedDemo(database, "another-fixture-password", 2048n);
    const demo = await database<{ id: string; quota_bytes: bigint; password_hash: string }[]>`
      SELECT id, quota_bytes, password_hash FROM users WHERE email = 'demo@example.test'
    `;
    expect(demo).toHaveLength(1);

    const [owner] = demo;
    if (!owner) throw new Error("Missing seeded owner.");
    expect(owner.quota_bytes).toBe(1073741824n);
    expect(await Bun.password.verify("local-fixture-password", owner.password_hash)).toBe(true);

    const folders = await database<{ name: string }[]>`SELECT name FROM drive_items ORDER BY name`;
    expect(folders.map(({ name }) => name)).toEqual(["Archive", "Projects"]);
    await expect(database`UPDATE users SET reserved_bytes = quota_bytes + 1 WHERE id = ${owner.id}`)
      .rejects.toMatchObject({ code: "23514" });

    const fileId = crypto.randomUUID();
    await database`INSERT INTO drive_items (id, owner_id, kind, name) VALUES (${fileId}, ${owner.id}, 'file', 'Notes')`;
    await expect(database`
      INSERT INTO drive_items (owner_id, parent_id, kind, name) VALUES (${owner.id}, ${fileId}, 'folder', 'Invalid')
    `).rejects.toMatchObject({ code: "23503" });
    await expect(database`UPDATE drive_items SET parent_id = ${fileId} WHERE id = ${fileId}`)
      .rejects.toMatchObject({ code: "23514" });
  } finally {
    await database.end();
    try {
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`;
    } finally {
      await admin.end();
    }
  }
}, 15_000);
