import type { CursorPage, DriveItem, QuotaBreakdown } from "@cloudvault/shared";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AuthForm } from "../src/components/auth-form";
import { FileBrowser } from "../src/components/file-browser";
import { StorageDetails, StorageSummary } from "../src/components/storage";
import { UploadManager } from "../src/components/uploads/upload-manager";
import { defaultQuery, driveHref } from "../src/lib/drive-query";
import { initialUploads, UploadQueue } from "../src/lib/uploads/queue";

const viewer: DriveItem = {
  id: "bf94ff7b-a0a8-41b8-ab9c-f47906feba44", ownerId: "c39a8640-99ca-4275-8332-b6f684a7feaa", parentId: null,
  permission: "viewer", name: "Q4 Plan.pdf", type: "document", kind: "file", mimeType: "application/pdf", sizeBytes: "1024",
  starred: true, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-20T00:00:00Z", trashedAt: null,
};

test("authentication renders associated fields and password guidance", () => {
  const html = renderToStaticMarkup(<AuthForm registration />);
  expect(html).toContain('for="email"');
  expect(html).toContain('autoComplete="new-password"');
  expect(html).toContain('aria-describedby="password-help"');
  expect(html).toContain("Use at least 12 characters.");
  expect(html).toContain('href="/sign-in"');
});

test("file layouts present viewer permissions without editor actions", () => {
  const page: CursorPage<DriveItem> = { items: [viewer], nextCursor: "next-page" };
  for (const layout of ["list", "grid"] as const) {
    const html = renderToStaticMarkup(<FileBrowser page={page} query={{ ...defaultQuery, layout }}
      selection={new Set<string>()} open={() => {}} run={() => {}} toggle={() => {}} selectPage={() => {}} disabled={false} />);
    expect(html).toContain("Q4 Plan.pdf");
    expect(html).toContain("Viewer");
    expect(html).toContain("Download");
    expect(html).toContain('href="/drive?');
    expect(html).toContain("cursor=next-page");
    expect(html).not.toContain("Move to Trash");
    expect(html).not.toContain("Rename");
  }
});

test("storage keeps the meter name and exact quota counts accessible", () => {
  const quota: QuotaBreakdown = {
    quotaBytes: "10240", usedBytes: "7168", reservedBytes: "1024", availableBytes: "2048", currentBytes: "5120",
    historyBytes: "2048", trashBytes: "1024", categories: { image: "5120", document: "0", audio: "0", video: "0", archive: "0", other: "0" },
  };
  const meter = renderToStaticMarkup(<StorageSummary quota={quota} />);
  expect(meter).toContain('aria-valuetext="7 KiB used of 10 KiB"');
  expect(meter).toContain('aria-valuenow="70"');
  const details = renderToStaticMarkup(<StorageDetails quota={quota} />);
  expect(details).toContain('title="7,168 bytes"');
  expect(details).toContain("Included in usage");
});

test("changing a scoped filter drops stale pagination and preserves file layout", () => {
  const query = { ...defaultQuery, layout: "grid" as const, q: "Q4 & notes", cursor: "old" };
  expect(driveHref(query, { type: "document" })).toBe("/drive?layout=grid&q=Q4+%26+notes&type=document");
  expect(driveHref(query, { layout: "list", cursor: query.cursor })).toBe("/drive?q=Q4+%26+notes&cursor=old");
});

test("the upload tray exposes a named disclosure with a matched panel", () => {
  const queue = new UploadQueue(viewer.ownerId);
  for (const visible of [false, true]) {
    const html = renderToStaticMarkup(<UploadManager queue={queue} state={initialUploads} visible={visible}
      changeVisibility={() => {}} focusRequest={0} />);
    expect(html).toContain('aria-label="Upload manager"');
    expect(html).toContain(`aria-expanded="${visible}"`);
    const panelId = html.match(/aria-controls="([^"]+)"/)?.[1];
    expect(panelId).toBeTruthy();
    expect(html).toContain(`id="${panelId}"`);
    expect(html.includes('hidden="" class="upload-panel"')).toBe(!visible);
  }
});
