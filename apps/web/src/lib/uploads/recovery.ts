import type { Admission } from "./transfer";

export type Recovery = Admission & { key: string; actorId: string; started: boolean; cancelRequested: boolean };
export interface RecoveryStore {
  load(actorId: string): Promise<Recovery[]>;
  put(entry: Recovery): Promise<void>;
  remove(key: string): Promise<void>;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validId = (value: unknown): value is string => typeof value === "string" && uuid.test(value);

function isRecovery(value: unknown, actorId: string): value is Recovery {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<Recovery>;
  const file = entry.fingerprint;
  const target = entry.target;
  const session = entry.session;
  return entry.actorId === actorId && validId(entry.requestId) && entry.key === `${actorId}:${entry.requestId}`
    && typeof entry.started === "boolean" && typeof entry.cancelRequested === "boolean"
    && Boolean(file && typeof file.name === "string" && typeof file.mimeType === "string"
      && Number.isSafeInteger(file.size) && file.size >= 0 && Number.isSafeInteger(file.modified)
      && (file.sample === null || /^[a-f0-9]{64}$/.test(file.sample)))
    && Boolean(target && typeof target.label === "string" && (target.parentId === null || validId(target.parentId))
      && (target.fileId === undefined || validId(target.fileId)) && (target.changeNote === undefined || typeof target.changeNote === "string"))
    && (session === null || Boolean(session && validId(session.id) && Number.isSafeInteger(session.chunkSize) && session.chunkSize > 0
      && Number.isSafeInteger(session.partCount) && session.partCount >= 0 && session.partCount <= 10_000 && typeof session.expiresAt === "string"));
}

export function indexedRecovery(): RecoveryStore {
  let opening: Promise<IDBDatabase> | undefined;
  const connection = () => opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("cloudvault-transfers", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("uploads", { keyPath: "key" }).createIndex("actor", "actorId");
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Upload recovery storage is locked."));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); opening = undefined; };
      resolve(db);
    };
  }).catch((error: unknown) => { opening = undefined; throw error; });

  async function transact<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const database = await connection();
    return new Promise<T>((resolve, reject) => {
      const txn = database.transaction("uploads", mode);
      const request = operation(txn.objectStore("uploads"));
      txn.oncomplete = () => resolve(request.result);
      txn.onabort = () => reject(txn.error ?? request.error ?? new Error("Upload recovery could not be saved."));
    });
  }

  return {
    async load(actorId) {
      const values: unknown[] = await transact("readonly", (store) => store.index("actor").getAll(actorId));
      return values.filter((value): value is Recovery => isRecovery(value, actorId));
    },
    async put(entry) { await transact("readwrite", (store) => store.put(entry)); },
    async remove(key) { await transact("readwrite", (store) => store.delete(key)); },
  };
}
