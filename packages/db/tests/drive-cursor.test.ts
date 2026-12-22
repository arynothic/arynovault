import { expect, test } from "bun:test";
import { cursorPage, cursorScope, decodeCursor } from "../src/drive/cursor";

const id = "ad137e1b-bbca-42cd-a355-a3a0bbb70403";

test("keyset cursors use the last returned row and retain exact sort keys", () => {
  const scope = cursorScope(["owner", "folder", "updated", "desc"]);
  const rows = [
    { id, cursorKey: "2026-01-01T00:00:00.000002Z" },
    { id: "50c071a7-deb5-4d7d-a280-6684407af1ac", cursorKey: "2026-01-01T00:00:00.000001Z" },
  ];
  const page = cursorPage(rows, 1, scope, (row) => row.id);
  expect(page.items).toEqual([id]);
  expect(decodeCursor(page.nextCursor ?? "", scope, "updated")).toEqual({
    id, key: "2026-01-01T00:00:00.000002Z",
  });
  expect(cursorPage(rows, 2, scope, (row) => row.id).nextCursor).toBeNull();
});

test("cursors reject mismatched queries and invalid database sort values", () => {
  const scope = cursorScope(["owner", "folder"]);
  const token = (key: string) => Buffer.from(JSON.stringify({ version: 1, scope, id, key })).toString("base64url");

  expect(() => decodeCursor(token("2026-02-30T00:00:00.000000Z"), scope, "updated"))
    .toThrow("Start a new page sequence");
  expect(() => decodeCursor(token("9223372036854775808"), scope, "size")).toThrow("Start a new page sequence");
  expect(() => decodeCursor(token("folder"), cursorScope(["different-owner", "folder"]), "type"))
    .toThrow("Start a new page sequence");
  expect(() => decodeCursor("bad*token", scope, "updated")).toThrow("Start a new page sequence");
});
