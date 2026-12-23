import assert from "node:assert/strict";
import type {
  FilePreview, ObjectAccess, QuotaBreakdown, RestoreResponse, ShareRedemption, UploadResult, UploadStatus, VersionHistory,
} from "../../packages/shared/src";

const MiB = 1024 ** 2;
const originalSize = 21 * MiB + 13;
const originalName = "multipart-fixture.bin";
const image = Uint8Array.from(Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAA4AAAAMCAIAAADd4huNAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFUlEQVQokWNgYPhPNGIYVfp/GAYWAAs0p1mys1S0AAAAAElFTkSuQmCC", "base64",
));

function pattern(offset: number, size: number) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const index = offset + i;
    bytes[i] = (index ^ (index >>> 11) ^ (index >>> 21)) & 255;
  }
  return bytes;
}

function expectedOriginal() {
  const hash = new Bun.CryptoHasher("sha256");
  for (let offset = 0; offset < originalSize; offset += MiB) hash.update(pattern(offset, Math.min(MiB, originalSize - offset)));
  return hash.digest("hex");
}

async function objectDigest(url: string) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  assert.equal(response.status, 200, "Presigned object read failed");
  assert(response.body);
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of response.body) hash.update(chunk);
  return hash.digest("hex");
}

/** Runs over the published web and S3 origins with a dedicated account. */
export async function verifyStack(origin: string) {
  const originUrl = new URL(origin);
  assert.equal(originUrl.href, originUrl.origin + "/", "Set WEB_ORIGIN to an exact browser origin");
  const base = originUrl.origin;
  let cookie = "";
  const uploads = new Set<string>();
  const files = new Set<string>();

  async function request(path: string, method = "GET", body?: unknown, signedIn = true) {
    return fetch(`${base}/${path}`, {
      method, redirect: "manual", signal: AbortSignal.timeout(45_000),
      headers: { Origin: base, ...(signedIn && cookie ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  async function success(response: Response, path: string, statuses: number[]) {
    if (!statuses.includes(response.status)) {
      const payload = await response.json().catch(() => null) as { error?: { code: string } } | null;
      throw new Error(`${path} returned ${response.status}${payload?.error?.code ? ` ${payload.error.code}` : ""}.`);
    }
    return response;
  }

  async function api<T>(resource: string, options?: { method?: string; body?: unknown; statuses?: number[]; anonymous?: boolean }): Promise<T> {
    const path = `api/v1/${resource}`;
    const response = await success(await request(path, options?.method, options?.body, !options?.anonymous), path, options?.statuses ?? [200]);
    return response.json() as Promise<T>;
  }

  async function prepare(name: string, size: number, mimeType: string, sha256: string, fileId?: string) {
    const status = await api<UploadStatus>("uploads/init", { method: "POST", statuses: [201],
      body: { name, size, mimeType, sha256, requestId: crypto.randomUUID(), ...(fileId ? { fileId } : {}) } });
    uploads.add(status.id);
    return status;
  }

  async function putPart(session: UploadStatus, part: number, bytes: Uint8Array<ArrayBuffer>, acknowledge: boolean) {
    const path = `uploads/${session.id}/parts/${part}`;
    const signed = await api<{ url: string; size: number }>(`${path}/presign`, { method: "POST" });
    assert.equal(signed.size, bytes.length);
    const checks = await fetch(signed.url, { method: "OPTIONS", headers: {
      Origin: base, "Access-Control-Request-Method": "PUT",
    }, signal: AbortSignal.timeout(15_000) });
    assert(checks.ok, "Storage PUT preflight failed");
    assert([base, "*"].includes(checks.headers.get("Access-Control-Allow-Origin") ?? ""), "Storage denied the web origin");
    const response = await fetch(signed.url, {
      method: "PUT", body: new Blob([bytes]), headers: { Origin: base }, redirect: "error", signal: AbortSignal.timeout(30_000),
    });
    assert(response.ok, `Storage PUT part ${part} returned ${response.status}`);
    const exposed = response.headers.get("Access-Control-Expose-Headers")?.toLowerCase().split(/,\s*/) ?? [];
    assert(exposed.includes("etag") || exposed.includes("*"), "Storage needs to expose ETag to the browser");
    const etag = response.headers.get("ETag");
    assert(etag, "Storage returned no part ETag");
    if (acknowledge) await success(await request(`api/v1/${path}/complete`, "POST", { etag, size: bytes.length }), path, [204]);
  }

  async function complete(sessionId: string) {
    const result = await api<UploadResult>(`uploads/${sessionId}/complete`, { method: "POST" });
    uploads.delete(sessionId);
    files.add(result.fileId);
    return result;
  }

  async function uploadSmall(name: string, mime: string, bytes: Uint8Array<ArrayBuffer>, current?: string) {
    const session = await prepare(name, bytes.byteLength, mime, Bun.CryptoHasher.hash("sha256", bytes, "hex"), current);
    assert.equal(session.partCount, 1);
    await putPart(session, 1, bytes, true);
    return complete(session.id);
  }

  async function download(fileId: string, versionId: string) {
    const access = await api<ObjectAccess>(`files/${fileId}/download?versionId=${versionId}`);
    return { digest: await objectDigest(access.url), key: new URL(access.url).pathname };
  }

  try {
    const id = crypto.randomUUID();
    const credentials = { email: `smoke-${id}@example.test`, password: crypto.randomUUID() };
    await api("auth/register", { method: "POST", statuses: [201], body: { ...credentials, displayName: "CloudVault stack smoke test" } });
    const login = await success(await request("api/v1/auth/login", "POST", credentials), "auth/login", [200]);
    cookie = login.headers.getSetCookie().find((value) => /^(?:__Host-)?cloudvault_session=/.test(value))?.split(";")[0] ?? "";
    assert(cookie, "The web proxy did not forward the session cookie");
    const drive = await success(await request("drive"), "drive", [200]);
    assert.match(await drive.text(), /My Drive/);

    const checksum = expectedOriginal();
    const session = await prepare(originalName, originalSize, "application/octet-stream", checksum);
    assert(session.partCount >= 3, "The smoke fixture must span at least three parts");
    await putPart(session, 1, pattern(0, session.chunkSize), false);
    // Simulate an interrupted client that sent a part but lost its response before acknowledgment.
    const resumed = await api<UploadStatus>(`uploads/${session.id}/status`);
    assert.deepEqual(resumed.parts.map(({ partNumber }) => partNumber), [1]);
    assert.equal(resumed.uploadedBytes, session.chunkSize);
    for (let part = 2; part <= session.partCount; part++) {
      const offset = (part - 1) * session.chunkSize;
      await putPart(session, part, pattern(offset, Math.min(session.chunkSize, originalSize - offset)), true);
    }
    const first = await complete(session.id);
    assert.deepEqual(await complete(session.id), first);
    assert.equal(first.versionNumber, 1);
    console.log(`Resumed multipart transfer after ${session.chunkSize} unacknowledged bytes and replayed completion.`);

    const patch = new TextEncoder().encode("CloudVault updated contents.");
    const second = await uploadSmall(originalName, "application/octet-stream", patch, first.fileId);
    const restore = await api<RestoreResponse>(`files/${first.fileId}/versions/${first.versionId}/restore`, {
      method: "POST", body: { requestId: crypto.randomUUID() },
    });
    assert.equal(restore.state, "completed");
    assert.equal(restore.result.versionNumber, 3);
    const history = await api<VersionHistory>(`files/${first.fileId}/versions`);
    assert.deepEqual(history.items.map(({ id }) => id), [restore.result.versionId, second.versionId, first.versionId]);
    const versions = [];
    for (const version of history.items) versions.push(await download(first.fileId, version.id));
    assert.equal(new Set(versions.map(({ key }) => key)).size, 3);
    assert.deepEqual(versions.map(({ digest }) => digest), [checksum, Bun.CryptoHasher.hash("sha256", patch, "hex"), checksum]);
    console.log("Verified three distinct object keys and the original bytes after a non-destructive restore.");

    const picture = await uploadSmall("thumbnail-fixture.png", "image/png", image);
    let preview: FilePreview | undefined;
    const deadline = Date.now() + 60_000;
    do {
      preview = await api<FilePreview>(`files/${picture.fileId}/preview`);
      assert.notEqual(preview.version.processingStatus, "failed", "The thumbnail worker reported a processing failure");
      if (preview.thumbnail && preview.version.processingStatus === "ready") break;
      await Bun.sleep(1_000);
    } while (Date.now() < deadline);
    assert(preview.thumbnail, "Worker did not publish a thumbnail before the deadline");
    assert.equal(preview.version.sha256, Bun.CryptoHasher.hash("sha256", image, "hex"));
    const thumbnail = await fetch(preview.thumbnail.url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
    assert(thumbnail.ok);
    assert.equal(thumbnail.headers.get("Content-Type"), "image/webp");
    const bytes = new Uint8Array(await thumbnail.arrayBuffer());
    assert.equal(new TextDecoder().decode(bytes.subarray(8, 12)), "WEBP");

    const shares = `drive/items/${picture.fileId}/shares/links`;
    const { token, link } = await api<{ token: string; link: { id: string } }>(shares, {
      method: "POST", body: { audience: "public", scope: "view" }, statuses: [201],
    });
    await success(await request("share", "GET", undefined, false), "share", [200]);
    const open = await api<ShareRedemption>("shares/redeem", { method: "POST", anonymous: true, body: { token, action: "preview" } });
    assert.equal(open.item.id, picture.fileId);
    assert.equal(open.scope, "view");
    assert(open.access);
    assert.equal(new URL(open.access.url).pathname, new URL(preview.thumbnail.url).pathname);
    await success(await request("api/v1/shares/redeem", "POST", { token, action: "download" }, false), "shares/redeem download", [403]);
    await success(await request(`api/v1/${shares}/${link.id}`, "DELETE"), "revoke share link", [204]);
    await success(await request("api/v1/shares/redeem", "POST", { token }, false), "redeem revoked share link", [404]);
    const quota = await api<QuotaBreakdown>("quota");
    assert.equal(quota.reservedBytes, "0");
    assert.equal(quota.historyBytes, String(originalSize + patch.length));
    assert.equal(quota.usedBytes, String(originalSize * 2 + patch.length + image.length));
    await api("jobs/stats");
    console.log("Verified worker checksum and WebP output, scoped link revocation, quota, and queue statistics.");
  } finally {
    if (cookie) {
      const end = async (resource: string, method: string, statuses: number[]) => {
        try { await success(await request(`api/v1/${resource}`, method), resource, statuses); }
        catch { console.warn(`Smoke fixture cleanup could not complete ${method} ${resource}.`); }
      };
      for (const id of uploads) await end(`uploads/${id}`, "DELETE", [204, 404]);
      for (const id of files) {
        await end(`drive/items/${id}`, "DELETE", [204, 404]);
        await end(`drive/items/${id}/permanent`, "DELETE", [204, 404]);
      }
      await end("auth/logout", "POST", [204]);
    }
  }
}

if (import.meta.main) {
  try { await verifyStack(process.env.WEB_ORIGIN ?? "http://localhost:3000"); }
  catch (error) {
    console.error(error instanceof Error ? error.message : "Stack smoke test failed.");
    process.exitCode = 1;
  }
}
