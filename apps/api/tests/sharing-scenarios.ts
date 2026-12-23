import {
  createDriveRepository, createQuotaRepository, createSharingRepository, createUploadRepository, createUserRepository,
  createVersionRepository, type Database,
} from "@cloudvault/db";
import { expect } from "bun:test";
import { createApi } from "../src/app";
import { readApiConfig } from "../src/config";
import { createPasswordService } from "../src/passwords";
import { newSessionToken, type AuthStore } from "../src/security-store";
import { createShareService, tokenDigest } from "../src/share-service";
import { createUploadCleanup, createUploadService } from "../src/upload-service";
import { createVersionService } from "../src/version-service";
import type { VersionFixture } from "./versions.integration.test";

export async function verifySharing(database: Database, fixture: VersionFixture, authStore: AuthStore) {
  const owner = crypto.randomUUID();
  const editor = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  const outsider = crypto.randomUUID();
  const email = (user: string) => `${user}@example.test`;
  for (const id of [owner, editor, viewer, outsider]) {
    await database`INSERT INTO users (id, email, display_name, password_hash, quota_bytes)
      VALUES (${id}, ${email(id)}, 'Collaborator', 'fixture', 100)`;
  }

  const drive = createDriveRepository(database);
  const sharing = createSharingRepository(database);
  const quota = createQuotaRepository(database);
  const uploads = createUploadRepository(database);
  const settings = { maxFileBytes: 100, ttlSeconds: 600, presignSeconds: 60, maxActive: 10, readUrlSeconds: 60 };
  const uploader = createUploadService(uploads, fixture.storage, fixture.progress, settings);
  const cleanup = createUploadCleanup(uploads, fixture.storage, fixture.progress);
  const versions = createVersionService({
    database, versions: createVersionRepository(database), restores: createUploadRepository(database, "restore"), storage: fixture.versions,
    multipart: fixture.storage, progress: fixture.progress, settings,
  });
  const passwords = await createPasswordService(2);
  const links = createShareService(sharing, fixture.versions, passwords, settings.readUrlSeconds);
  const root = await drive.createFolder(owner, { name: "Private parent", parentId: null });
  const shared = await drive.createFolder(owner, { name: "Shared", parentId: root.id });
  const child = await drive.createFolder(owner, { name: "Report", parentId: shared.id });

  expect(await sharing.lookup(email(viewer))).toMatchObject({ userId: viewer });
  await sharing.add(owner, shared.id, email(editor), "editor");
  await sharing.add(owner, shared.id, email(viewer), "viewer");
  await sharing.add(owner, child.id, email(editor), "viewer");
  expect(await drive.get(editor, child.id)).toMatchObject({ ownerId: owner, permission: "viewer" });
  expect((await drive.breadcrumbs(editor, child.id)).map(({ id }) => id)).toEqual([shared.id, child.id]);
  expect((await drive.list(editor, { view: "shared", limit: 10 })).items.map(({ id }) => id)).toEqual([shared.id]);
  expect((await drive.search(viewer, { q: "Shared", limit: 10 })).items[0]).toMatchObject({ id: shared.id, parentId: null });
  expect((await drive.search(viewer, { q: "Report", limit: 10 })).items.map(({ id }) => id)).toEqual([child.id]);
  expect((await drive.search(viewer, { q: "Private", limit: 10 })).items).toEqual([]);
  await expect(drive.update(editor, child.id, { name: "Denied" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(drive.trash(viewer, child.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(sharing.add(viewer, child.id, email(outsider), "viewer")).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await drive.update(viewer, child.id, { starred: true })).toMatchObject({ starred: true });
  expect(await drive.get(owner, child.id)).toMatchObject({ starred: false });
  expect((await drive.list(viewer, { view: "starred", limit: 10 })).items.map(({ id }) => id)).toEqual([child.id]);
  expect(await sharing.change(owner, child.id, editor, "editor")).toMatchObject({ role: "editor" });
  await sharing.revoke(owner, child.id, editor);
  expect(await drive.update(editor, child.id, { name: "Report drafts" })).toMatchObject({ permission: "editor" });

  const request = { name: "Report.txt", size: 60, mimeType: "text/plain", parentId: child.id };
  await expect(uploader.init(viewer, { ...request, requestId: crypto.randomUUID() })).rejects.toMatchObject({ code: "FORBIDDEN" });
  const admissions = await Promise.allSettled([
    uploader.init(editor, { ...request, requestId: crypto.randomUUID() }),
    uploader.init(owner, { ...request, requestId: crypto.randomUUID() }),
  ]);
  const accepted = admissions.filter((admission) => admission.status === "fulfilled");
  expect(accepted).toHaveLength(1);
  expect(admissions.find((admission) => admission.status === "rejected")).toMatchObject({ reason: { code: "QUOTA_EXCEEDED" } });
  const reservation = accepted[0]?.value;
  if (!reservation) throw new Error("Expected one quota reservation.");
  expect(await quota.get(owner)).toMatchObject({ usedBytes: "0", reservedBytes: "60", availableBytes: "40" });
  expect(await quota.get(editor)).toMatchObject({ usedBytes: "0", reservedBytes: "0" });
  await expect(uploader.presign(outsider, reservation.id, 1)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await cleanup.abort(owner, reservation.id);

  const reusedId = crypto.randomUUID();
  const duplicate = await Promise.allSettled([
    uploader.init(editor, { ...request, requestId: reusedId }),
    uploader.init(editor, { ...request, requestId: reusedId, parentId: null }),
  ]);
  expect(duplicate.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
  expect(duplicate.find((attempt) => attempt.status === "rejected")).toMatchObject({ reason: { code: "UPLOAD_REQUEST_CONFLICT" } });
  const admitted = duplicate[0]?.status === "fulfilled" ? duplicate[0] : duplicate[1];
  if (admitted?.status !== "fulfilled") throw new Error("Expected a single idempotency claim.");
  await cleanup.abort(editor, admitted.value.id);
  expect(await quota.get(owner)).toMatchObject({ reservedBytes: "0" });
  expect(await quota.get(editor)).toMatchObject({ reservedBytes: "0" });

  async function publish(size: number, fileId?: string) {
    const target = fileId === undefined ? { parentId: child.id } : { parentId: null, fileId };
    const session = await uploader.init(editor, { ...request, ...target, size, requestId: crypto.randomUUID() });
    expect(await uploads.get(editor, session.id)).toMatchObject({ ownerId: owner, actorId: editor });
    const signed = await uploader.presign(editor, session.id, 1);
    const etag = await fixture.transfer(signed.url, new Uint8Array(size).fill(65));
    await uploader.acknowledge(editor, session.id, 1, { etag, size });
    return uploader.complete(editor, session.id);
  }

  const first = await publish(20);
  const latest = await publish(30, first.fileId);
  const fileActivity = await drive.itemActivity(viewer, first.fileId, { limit: 10 });
  expect(fileActivity.items.map(({ action }) => action)).toEqual(["version_uploaded", "file_uploaded"]);
  expect(fileActivity.items[0]).toMatchObject({ actor: "member", versionNumber: 2 });
  expect(Object.keys(fileActivity.items[0] ?? {})).not.toContain("actorId");
  await expect(drive.itemActivity(outsider, first.fileId, { limit: 10 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  const history = await versions.list(viewer, first.fileId, { limit: 10 });
  expect(history.items.map(({ uploaderId }) => uploaderId)).toEqual([editor, editor]);
  expect((await versions.download(viewer, first.fileId, first.versionId)).version.id).toBe(first.versionId);
  await expect(versions.list(outsider, first.fileId, { limit: 10 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(versions.download(outsider, first.fileId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(versions.delete(viewer, first.fileId, first.versionId)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(versions.delete(editor, first.fileId, first.versionId)).rejects.toMatchObject({ code: "FORBIDDEN" });

  const protectedLink = await links.createLink(owner, shared.id, { audience: "public", scope: "view", password: "fixture-password" });
  const view = { token: protectedLink.token, password: "fixture-password" };
  const [stored] = await database<{ token: string; password: string }[]>`
    SELECT token_digest AS token, password_hash AS password FROM share_links WHERE id = ${protectedLink.link.id}
  `;
  expect(stored).toMatchObject({ token: tokenDigest(protectedLink.token), password: expect.stringContaining("$argon2id$") });
  expect(await sharing.list(owner, shared.id)).toMatchObject({ links: [protectedLink.link] });
  await expect(links.redeem(null, { token: view.token, action: "browse" })).rejects.toMatchObject({ code: "SHARE_PASSWORD_REQUIRED" });
  await expect(links.redeem(null, { ...view, password: "fixture-wrong", action: "browse" })).rejects.toMatchObject({ code: "SHARE_PASSWORD_INVALID" });
  expect(await links.redeem(null, { ...view, action: "browse" })).toMatchObject({
    item: { id: shared.id, parentId: null }, children: [{ id: child.id }],
  });
  expect(await links.redeem(null, { ...view, itemId: first.fileId, versionId: first.versionId, action: "preview" })).toMatchObject({
    scope: "view", kind: "text", access: { headers: { Range: "bytes=0-19" } }, version: { id: first.versionId },
  });
  await expect(links.redeem(null, { ...view, itemId: first.fileId, action: "download" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(links.redeem(null, { ...view, itemId: root.id, action: "browse" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await sharing.revokeLink(owner, shared.id, protectedLink.link.id);
  await expect(links.redeem(null, { ...view, action: "browse" })).rejects.toMatchObject({ code: "NOT_FOUND" });

  const config = readApiConfig({ DATABASE_URL: "postgres://localhost/cloudvault", API_LOG_LEVEL: "silent" });
  const api = createApi(config, {
    users: createUserRepository(database), authStore, passwords, drive, versions, uploads: uploader, shares: links, quota,
    checkPostgres: async () => true, checkRedis: async () => true,
  });
  const sessionToken = newSessionToken();
  const sessionHeaders = { origin: "http://localhost:3000", cookie: `cloudvault_session=${sessionToken}` };
  try {
    await authStore.startSession(sessionToken, viewer, undefined);
    expect((await api.inject({ url: "/api/v1/quota" })).statusCode).toBe(401);
    const usage = await api.inject({ url: "/api/v1/quota", headers: sessionHeaders });
    expect(usage.statusCode).toBe(200);
    expect(usage.json()).toMatchObject({ usedBytes: "0", reservedBytes: "0" });
    const denied = await api.inject({
      method: "PATCH", url: `/api/v1/drive/items/${child.id}`, headers: sessionHeaders, payload: { name: "Denied" },
    });
    expect(denied.statusCode).toBe(403);
    const revoked = await api.inject({
      method: "POST", url: "/api/v1/shares/redeem", headers: { origin: sessionHeaders.origin },
      payload: { token: protectedLink.token, action: "browse" }, remoteAddress: "192.0.2.23",
    });
    expect(revoked.statusCode).toBe(404);
    expect(revoked.headers["cache-control"]).toBe("no-store");
  } finally {
    await authStore.revokeSession(sessionToken);
    await api.close();
  }

  const restricted = await links.createLink(owner, first.fileId, {
    audience: "private", scope: "download", expiresAt: new Date(Date.now() + 30_000).toISOString(),
  });
  const download = { token: restricted.token, action: "download" } as const;
  await expect(links.redeem(null, download)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(links.redeem(outsider, download)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await links.redeem(viewer, download)).toMatchObject({ version: { id: latest.versionId }, access: { url: expect.any(String) } });
  await database`UPDATE share_links SET expires_at = clock_timestamp() - interval '1 second' WHERE id = ${restricted.link.id}`;
  await expect(links.redeem(viewer, download)).rejects.toMatchObject({ code: "NOT_FOUND" });

  const interrupted = await uploader.init(editor, { ...request, size: 50, requestId: crypto.randomUUID() });
  await sharing.revoke(owner, shared.id, editor);
  await expect(uploader.presign(editor, interrupted.id, 1)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(uploader.complete(editor, interrupted.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await cleanup.abort(owner, interrupted.id);
  expect(await quota.get(owner)).toMatchObject({
    usedBytes: "50", reservedBytes: "0", availableBytes: "50", currentBytes: "30", historyBytes: "20", trashBytes: "0",
    categories: { document: "30" },
  });
  await drive.trash(owner, shared.id);
  expect(await quota.get(owner)).toMatchObject({ usedBytes: "50", trashBytes: "50" });
  expect((await drive.list(viewer, { view: "shared", limit: 10 })).items).toEqual([]);
  expect((await drive.activity(owner, { limit: 100 })).items.map(({ action }) => action)).toEqual(expect.arrayContaining([
    "collaborator_added", "collaborator_changed", "collaborator_removed", "share_link_created", "share_link_revoked",
  ]));
}
