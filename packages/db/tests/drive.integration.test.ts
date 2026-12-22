import { expect, test } from "bun:test";
import { createDatabase, databaseUrl, type Database } from "../src/database";
import { createDriveRepository } from "../src/drive";
import { migrate } from "../src/migrate";

export async function verifyDrive(database: Database) {
  const drive = createDriveRepository(database);
  const owner = crypto.randomUUID();
  const visitor = crypto.randomUUID();
  await database`
    INSERT INTO users (id, email, display_name, password_hash, quota_bytes) VALUES
      (${owner}, ${`${owner}@example.test`}, 'Owner', 'fixture', 1000),
      (${visitor}, ${`${visitor}@example.test`}, 'Visitor', 'fixture', 1000)
  `;

  const root = await drive.createFolder(owner, { name: "Projects", parentId: null });
  const child = await drive.createFolder(owner, { name: "Reports", parentId: root.id });
  const separate = await drive.createFolder(owner, { name: "Separate", parentId: null });
  expect((await drive.breadcrumbs(owner, child.id)).map((item) => item.name)).toEqual(["Projects", "Reports"]);
  await expect(drive.update(owner, root.id, { parentId: child.id })).rejects.toMatchObject({ code: "MOVE_CYCLE" });
  await expect(drive.createFolder(visitor, { name: "Denied", parentId: root.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(drive.get(visitor, child.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await drive.search(visitor, { q: "Projects", limit: 10 })).items).toEqual([]);

  const moved = await drive.update(owner, child.id, { name: "Quarterly", parentId: separate.id, starred: true });
  expect(moved).toMatchObject({ name: "Quarterly", parentId: separate.id, starred: true });
  expect((await drive.list(owner, { view: "starred", limit: 10 })).items.map((item) => item.id)).toEqual([child.id]);

  const copied = await drive.copyFolder(owner, separate.id, { parentId: null, name: "Copy" });
  const children = await drive.list(owner, { view: "folder", parentId: copied.id, limit: 10 });
  expect(children.items).toHaveLength(1);
  expect(children.items[0]).toMatchObject({ name: "Quarterly", parentId: copied.id, starred: false });
  expect(children.items[0]?.id).not.toBe(child.id);

  await drive.trash(owner, child.id);
  await drive.trash(owner, separate.id);
  expect((await drive.list(owner, { view: "trash", limit: 10 })).items.map((item) => item.id)).toEqual([separate.id]);
  expect((await drive.list(owner, { view: "starred", limit: 10 })).items).toEqual([]);
  expect((await drive.search(owner, { q: "Quarterly", limit: 10 })).items.map((item) => item.parentId)).toEqual([copied.id]);
  await expect(drive.restore(owner, child.id)).rejects.toMatchObject({ code: "PARENT_IN_TRASH" });
  await drive.restore(owner, separate.id);
  expect((await drive.list(owner, { view: "folder", parentId: separate.id, limit: 10 })).items).toEqual([]);
  expect((await drive.list(owner, { view: "trash", limit: 10 })).items.map((item) => item.id)).toEqual([child.id]);
  await drive.restore(owner, child.id);
  expect((await drive.list(owner, { view: "folder", parentId: separate.id, limit: 10 })).items[0]?.id).toBe(child.id);

  await expect(drive.purgeFolder(owner, copied.id)).rejects.toMatchObject({ code: "ITEM_NOT_TRASHED" });
  await drive.trash(owner, copied.id);
  await drive.purgeFolder(owner, copied.id);
  await expect(drive.get(owner, copied.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await drive.list(owner, { view: "trash", limit: 10 })).items).toEqual([]);

  const later = "50c071a7-deb5-4d7d-a280-6684407af1ac";
  const earlier = "ad137e1b-bbca-42cd-a355-a3a0bbb70403";
  await database`
    INSERT INTO drive_items (id, owner_id, parent_id, kind, name, mime_type, size_bytes, updated_at)
    VALUES
      (${later}, ${owner}, ${root.id}, 'file', 'Budget 100%.pdf', 'application/pdf', 20, '2026-01-01T00:00:00.000002Z'),
      (${earlier}, ${owner}, ${root.id}, 'file', 'Budget 100X.pdf', 'application/pdf', 10, '2026-01-01T00:00:00.000001Z')
  `;
  const search = await drive.search(owner, { q: "budget 100%", type: "document", limit: 10 });
  expect(search.items.map((item) => item.id)).toEqual([later]);
  expect(search.items[0]?.sizeBytes).toBe("20");

  const listQuery = { view: "folder", parentId: root.id, sort: "updated", limit: 1 } as const;
  const first = await drive.list(owner, listQuery);
  expect(first.items[0]?.id).toBe(later);
  expect(first.nextCursor).not.toBeNull();
  const second = await drive.list(owner, { ...listQuery, cursor: first.nextCursor ?? "" });
  expect(second.items[0]?.id).toBe(earlier);
  expect(second.nextCursor).toBeNull();
  await expect(drive.list(owner, { ...listQuery, sort: "size", cursor: first.nextCursor ?? "" }))
    .rejects.toMatchObject({ code: "INVALID_CURSOR" });

  const bySize = await drive.list(owner, { ...listQuery, sort: "size", limit: 10 });
  expect(bySize.items.map((item) => item.sizeBytes)).toEqual(["10", "20"]);
  await expect(drive.copyFolder(owner, root.id, { parentId: null })).rejects.toMatchObject({ code: "FOLDER_HAS_FILES" });
  await drive.trash(owner, root.id);
  await expect(drive.purgeFolder(owner, root.id)).rejects.toMatchObject({ code: "FOLDER_HAS_FILES" });
  expect((await drive.search(owner, { q: "Budget", limit: 10 })).items).toEqual([]);
  await drive.restore(owner, root.id);

  const activity = await drive.activity(owner, { limit: 2 });
  expect(activity.items).toHaveLength(2);
  const next = await drive.activity(owner, { limit: 100, cursor: activity.nextCursor ?? "" });
  const events = [...activity.items, ...next.items];
  expect(new Set(events.map((event) => event.id)).size).toBe(events.length);
  expect(events.map((event) => event.action)).toEqual(expect.arrayContaining([
    "folder_created", "item_renamed", "item_moved", "item_starred", "item_trashed", "item_restored",
    "folder_copied", "folder_purged",
  ]));
  expect(events.every((event) => event.actorId === owner)).toBe(true);
  expect((await drive.activity(visitor, { limit: 10 })).items).toEqual([]);

  const left = await drive.createFolder(owner, { name: "Left", parentId: null });
  const right = await drive.createFolder(owner, { name: "Right", parentId: null });
  const competing = await Promise.allSettled([
    drive.update(owner, left.id, { parentId: right.id }),
    drive.update(owner, right.id, { parentId: left.id }),
  ]);
  expect(competing.filter((move) => move.status === "fulfilled")).toHaveLength(1);
  expect(competing.find((move) => move.status === "rejected")).toMatchObject({ reason: { code: "MOVE_CYCLE" } });
}

test.skipIf(process.env.CLOUDVAULT_INTEGRATION !== "1")("PostgreSQL enforces drive visibility, cycle safety and keyset cursors", async () => {
  const url = databaseUrl(process.env.DATABASE_URL);
  const schema = `cloudvault_drive_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = createDatabase(url.href);
  url.searchParams.set("search_path", schema);
  const database = createDatabase(url.href);

  try {
    await admin`CREATE SCHEMA ${admin(schema)}`;
    await migrate(database);
    await verifyDrive(database);
  } finally {
    try {
      await database.end();
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`;
    } finally {
      await admin.end();
    }
  }
}, 20_000);
