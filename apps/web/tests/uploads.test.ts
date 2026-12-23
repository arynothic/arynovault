import type { UploadedPart, UploadStatus } from "@cloudvault/shared";
import { expect, test } from "bun:test";
import { RequestError } from "../src/lib/http";
import { UploadQueue } from "../src/lib/uploads/queue";
import type { Recovery, RecoveryStore } from "../src/lib/uploads/recovery";
import { fingerprint, matchesFile, retryUpload, transferUpload, wait, type Session, type TransferDependencies, type TransferProgress } from "../src/lib/uploads/transfer";

const result = { fileId: crypto.randomUUID(), versionId: crypto.randomUUID(), versionNumber: 1 };
const actor = crypto.randomUUID();
const session = { id: crypto.randomUUID(), chunkSize: 5, partCount: 8, expiresAt: "2030-06-01T00:00:00Z" };
const original = "000001111122222333334444455555666667777";
const file = new File([original], "sprint.txt", { type: "text/plain", lastModified: 12345 });
const target = { parentId: null, label: "My Drive" };
const partCount = session.partCount;

function apiError(status: number, code: "UPLOAD_PARTS_INCOMPLETE" | "DEPENDENCY_UNAVAILABLE" | "RATE_LIMITED", retryAfter = 0) {
  return new RequestError(status, { code, requestId: "test", message: code }, retryAfter);
}

function storage() {
  const parts = new Map<number, { part: UploadedPart; bytes: string }>();
  const puts: number[] = [];
  let published = false;
  let active = 0;
  let maxActive = 0;
  let completeCalls = 0;
  let initCalls = 0;
  let statusCalls = 0;
  const status = (): UploadStatus => ({
    ...session, state: published ? "completed" : "active", expectedSize: file.size, parts: [...parts.values()].map(({ part }) => part),
    uploadedBytes: [...parts.values()].reduce((sum, { part }) => sum + part.size, 0), result: published ? result : null,
  });
  const deps: TransferDependencies = {
    delay: async () => {},
    api: {
      async init() { initCalls++; return status(); },
      async status() { statusCalls++; return status(); },
      async presign(_id, partNumber) {
        return { url: `https://cloudvault.example.test/${partNumber}`, method: "PUT", partNumber, size: Math.min(5, file.size - (partNumber - 1) * 5), expiresIn: 60 };
      },
      async acknowledge() { return undefined; },
      async complete() {
        completeCalls++;
        if (parts.size !== partCount) throw apiError(409, "UPLOAD_PARTS_INCOMPLETE");
        if (!published) { published = true; throw apiError(503, "DEPENDENCY_UNAVAILABLE"); }
        return result;
      },
      async abort() { parts.clear(); return undefined; },
    },
    async put(url, chunk, signal, progress) {
      const number = Number(new URL(url).pathname.slice(1));
      active++;
      maxActive = Math.max(active, maxActive);
      puts.push(number);
      const etag = `"part-${number}"`;
      try {
        const bytes = await chunk.text();
        if (number >= 4) await wait(20, signal);
        signal.throwIfAborted();
        parts.set(number, { part: { partNumber: number, size: chunk.size, etag }, bytes });
        progress(chunk.size);
        return etag;
      } finally { active--; }
    },
  };
  return { deps, parts, puts, counts: () => ({ active, maxActive, completeCalls, initCalls, statusCalls }) };
}

test("abort during multipart, then reconcile storage and send only missing parts", async () => {
  const fixture = storage();
  const record = { requestId: crypto.randomUUID(), target, fingerprint: await fingerprint(file), session: null as Session | null };
  const controller = new AbortController();
  const reports: TransferProgress[] = [];
  const callbacks = {
    async remember(value: Session) { record.session = value; },
    progress(update: TransferProgress) {
      reports.push(update);
      if (update.completed.length === 3) controller.abort();
    },
    finalizing() {},
  };
  await expect(transferUpload(record, file, controller.signal, callbacks, fixture.deps)).rejects.toThrow();
  expect(record.session).toEqual(session);
  expect(fixture.counts()).toMatchObject({ active: 0, maxActive: 3, completeCalls: 0, initCalls: 1 });
  const existing = [...fixture.parts.keys()];
  expect(existing).toEqual([1, 2, 3]);
  const afterInterruption = fixture.puts.length;
  const resume = { ...callbacks, progress: (update: TransferProgress) => { reports.push(update); } };
  expect(await transferUpload(record, file, new AbortController().signal, resume, fixture.deps)).toEqual(result);
  expect(fixture.puts.slice(afterInterruption).sort()).toEqual([4, 5, 6, 7, 8]);
  expect([...fixture.parts].sort(([a], [b]) => a - b).map(([, part]) => part.bytes).join("")).toBe(original);
  expect(fixture.counts()).toMatchObject({ active: 0, maxActive: 3, completeCalls: 2, initCalls: 1, statusCalls: 2 });
  expect(reports.at(-1)).toMatchObject({ uploaded: file.size, verified: file.size });
  expect(await transferUpload(record, file, new AbortController().signal, resume, fixture.deps)).toEqual(result);
  expect(fixture.counts().completeCalls).toBe(2);
});

test("retries an acknowledgment without sending the original part again", async () => {
  const fixture = storage();
  const attempts = new Map<number, number>();
  fixture.deps.api.acknowledge = async (_id, { partNumber }) => {
    const count = (attempts.get(partNumber) ?? 0) + 1;
    attempts.set(partNumber, count);
    if (count === 1) throw apiError(503, "DEPENDENCY_UNAVAILABLE");
  };
  const identity = await fingerprint(file);
  await transferUpload({ requestId: crypto.randomUUID(), fingerprint: identity, target, session: null }, file, new AbortController().signal, {
    async remember() {}, progress() {}, finalizing() {},
  }, fixture.deps);
  expect(fixture.puts).toHaveLength(8);
  expect(Array.from(attempts.values())).toEqual(Array(8).fill(2));
});

test("retries respect throttling and stop when the signal is aborted", async () => {
  const controller = new AbortController();
  const delays: number[] = [];
  let calls = 0;
  const action = retryUpload(async () => {
    calls++;
    throw apiError(429, "RATE_LIMITED", 8);
  }, controller.signal, async (ms) => { delays.push(ms); controller.abort(); });
  await expect(action).rejects.toThrow();
  expect(calls).toBe(1);
  expect(delays).toEqual([8000]);
});

function memoryStore(records: Map<string, Recovery>): RecoveryStore {
  return {
    async load(id) { return [...records.values()].filter((entry) => entry.actorId === id); },
    async put(entry) { records.set(entry.key, structuredClone(entry)); },
    async remove(key) { records.delete(key); },
  };
}

async function until(condition: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (condition()) return;
    await Bun.sleep(5);
  }
  throw new Error("Queue did not reach the expected state.");
}

test("a refreshed queue recovers a fingerprint and session without storing file bytes", async () => {
  const store = new Map<string, Recovery>();
  const fixture = storage();
  const queue = new UploadQueue(actor, memoryStore(store), (record, payload, signal, callbacks) =>
    transferUpload(record, payload, signal, callbacks, fixture.deps), fixture.deps.api, (_key, task) => task());
  queue.start();
  await queue.add([file], target);
  await until(() => fixture.parts.size >= 3);
  queue.stop();
  await until(() => fixture.counts().active === 0);
  expect([...store.values()][0]?.session).toEqual(session);
  const revived = new UploadQueue(actor, memoryStore(store), (record, payload, signal, callbacks) =>
    transferUpload(record, payload, signal, callbacks, fixture.deps), fixture.deps.api, (_key, task) => task());
  revived.start();
  await until(() => revived.snapshot().entries[0]?.phase === "recover");
  const key = revived.snapshot().entries[0]?.record.key ?? "";
  const different = new File(["!".repeat(file.size)], file.name, { type: file.type, lastModified: file.lastModified });
  expect(matchesFile(await fingerprint(file), await fingerprint(different))).toBe(false);
  await revived.reselect(key, different);
  expect(revived.snapshot().entries[0]?.phase).toBe("recover");
  await revived.reselect(key, file);
  await until(() => revived.snapshot().entries[0]?.phase === "complete");
  expect(store.size).toBe(0);
  expect(fixture.counts().initCalls).toBe(1);
  revived.stop();
});

test("canceling a persisted but unstarted file avoids creating a multipart upload", async () => {
  const entries = new Map<string, Recovery>();
  const fixture = storage();
  const queue = new UploadQueue(actor, memoryStore(entries), transferUpload, fixture.deps.api, (_key, task) => task());
  await queue.add([file], target);
  const record = [...entries.values()][0];
  expect(record?.started).toBe(false);
  if (!record) throw new Error("Missing recovery record.");
  await queue.cancel(record.key);
  queue.start();
  await until(() => queue.snapshot().entries[0]?.phase === "canceled");
  expect(fixture.counts().initCalls).toBe(0);
  expect(entries.size).toBe(0);
  queue.stop();
});
