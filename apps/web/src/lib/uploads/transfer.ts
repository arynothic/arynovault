import type { UploadedPart, UploadResult, UploadStatus } from "@cloudvault/shared";
import { browserApi, RequestError } from "../http";

const partWorkers = 3;
const sampleLength = 32 * 1024;

export type Target = { parentId: string | null; fileId?: string; label: string; changeNote?: string };
export type Fingerprint = { name: string; size: number; modified: number; mimeType: string; sample: string | null };
export type Session = Pick<UploadStatus, "id" | "chunkSize" | "partCount" | "expiresAt">;
export type Admission = { requestId: string; fingerprint: Fingerprint; target: Target; session: Session | null };
export type TransferProgress = { uploaded: number; verified: number; completed: readonly number[]; sending: readonly number[]; speed: number };

export async function fingerprint(file: File): Promise<Fingerprint> {
  const ending = file.slice(Math.max(sampleLength, file.size - sampleLength));
  const slice = new Blob([file.slice(0, sampleLength), ending]);
  const sample = globalThis.crypto?.subtle
    ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await slice.arrayBuffer())), (byte) => byte.toString(16).padStart(2, "0")).join("")
    : null;
  return { name: file.name, size: file.size, modified: file.lastModified, mimeType: file.type, sample };
}

export function matchesFile(left: Fingerprint, right: Fingerprint) {
  return left.name === right.name && left.size === right.size && left.modified === right.modified
    && left.mimeType === right.mimeType && left.sample === right.sample;
}

type SignedPart = { url: string; method: "PUT"; partNumber: number; size: number; expiresIn: number };

export const uploadApi = {
  init(record: Admission, signal: AbortSignal) {
    const { requestId, fingerprint, target } = record;
    return browserApi<UploadStatus>("uploads/init", { method: "POST", signal, timeoutMs: 55_000, body: {
      requestId, name: fingerprint.name, size: fingerprint.size, mimeType: fingerprint.mimeType || undefined,
      parentId: target.parentId, fileId: target.fileId, changeNote: target.changeNote,
    } });
  },
  status(id: string, signal: AbortSignal) {
    return browserApi<UploadStatus>(`uploads/${id}/status`, { signal, timeoutMs: 55_000 });
  },
  presign(id: string, number: number, signal: AbortSignal) {
    return browserApi<SignedPart>(`uploads/${id}/parts/${number}/presign`, { method: "POST", signal });
  },
  acknowledge(id: string, part: UploadedPart, signal: AbortSignal) {
    return browserApi<undefined>(`uploads/${id}/parts/${part.partNumber}/complete`, { method: "POST", signal, body: { size: part.size, etag: part.etag } });
  },
  complete(id: string, signal: AbortSignal) {
    return browserApi<UploadResult>(`uploads/${id}/complete`, { method: "POST", signal, timeoutMs: 55_000 });
  },
  abort(id: string, signal: AbortSignal) {
    return browserApi<undefined>(`uploads/${id}`, { method: "DELETE", signal, timeoutMs: 55_000 });
  },
};

export function wait(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

class PartTransferError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); }
}

export function putPart(url: string, bytes: Blob, signal: AbortSignal, progress: (size: number) => void): Promise<string> {
  signal.throwIfAborted();
  const endpoint = new URL(url);
  if (!/^https?:$/.test(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new PartTransferError("The storage address is invalid. Retry this upload.", false);
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let timer: ReturnType<typeof setTimeout>;
    let transferTimeout = false;
    function refreshTimer() {
      clearTimeout(timer);
      timer = setTimeout(() => { transferTimeout = true; xhr.abort(); }, 60_000);
    }
    function release() {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
    function abort() { xhr.abort(); }
    xhr.upload.addEventListener("progress", (event) => { refreshTimer(); progress(event.loaded); });
    xhr.addEventListener("load", () => {
      release();
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new PartTransferError("Storage could not receive a file part. Retry the upload.", xhr.status >= 500 || [403, 408, 429].includes(xhr.status)));
        return;
      }
      const etag = xhr.getResponseHeader("ETag");
      if (etag) resolve(etag);
      else reject(new PartTransferError("Storage did not expose ETag. Check the bucket’s CORS settings and retry.", false));
    });
    xhr.addEventListener("error", () => {
      release();
      reject(new PartTransferError("The connection to storage was interrupted. Retry when the connection returns.", true));
    });
    xhr.addEventListener("abort", () => {
      release();
      reject(transferTimeout ? new PartTransferError("This file part stopped transferring. Retry the upload.", true) : signal.reason);
    });
    signal.addEventListener("abort", abort, { once: true });
    // The browser supplies the exact Blob length required by the signed request.
    try {
      xhr.open("PUT", endpoint.href);
      refreshTimer();
      xhr.send(bytes);
    } catch {
      release();
      reject(new PartTransferError("Unable to start the part transfer. Retry the upload.", true));
    }
  });
}

function retryable(error: unknown) {
  if (error instanceof PartTransferError) return error.retryable;
  return error instanceof RequestError && (error.status >= 500 || error.status === 429 || error.detail?.code === "UPLOAD_BUSY");
}

export async function retryUpload<T>(action: () => Promise<T>, signal: AbortSignal, delay = wait): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try { return await action(); } catch (error) {
      signal.throwIfAborted();
      if (attempt >= 3 || !retryable(error)) throw error;
      const retryAfter = error instanceof RequestError ? error.retryAfter * 1000 : 0;
      await delay(Math.max(retryAfter, 400 * 2 ** attempt + Math.random() * 200), signal);
    }
  }
}

export type TransferDependencies = { api: typeof uploadApi; put: typeof putPart; delay?: typeof wait };

export async function transferUpload(record: Admission, file: File, signal: AbortSignal, callbacks: {
  remember(session: Session): Promise<void>;
  progress(update: TransferProgress): void;
  finalizing(): void;
}, { api, put, delay }: TransferDependencies = { api: uploadApi, put: putPart }) {
  const retry = <T>(action: () => Promise<T>) => retryUpload(action, signal, delay);
  const init = () => retry(() => api.init(record, signal));
  const previous = record.session;
  let status = previous ? await retry(() => api.status(previous.id, signal)) : await init();
  if (status.state === "initializing") status = await init();
  const { id, chunkSize, partCount, expectedSize } = status;
  if (expectedSize !== file.size || !Number.isSafeInteger(chunkSize) || chunkSize < 1 || partCount > 10_000
    || partCount !== Math.ceil(file.size / chunkSize) || (record.session !== null && record.session.chunkSize !== chunkSize)) {
    throw new Error("The upload no longer matches this file. Cancel it and select the file again.");
  }
  await callbacks.remember({ id, chunkSize, partCount, expiresAt: status.expiresAt });
  if (!previous && status.state === "active" && partCount > 0) status = await retry(() => api.status(id, signal));

  // A lost completion response is resolved with the same session and idempotent complete call.
  for (let round = 0; round < 2; round++) {
    if (status.result) return status.result;
    if (status.state === "aborted" || status.state === "aborting") throw new Error("This upload was canceled. Remove it and select the file again.");
    if (status.state === "active") {
      await transferMissing(status.parts);
    }
    callbacks.finalizing();
    try {
      return await retry(() => api.complete(id, signal));
    } catch (error) {
      if (round || !(error instanceof RequestError) || error.detail?.code !== "UPLOAD_PARTS_INCOMPLETE") throw error;
      status = await retry(() => api.status(id, signal));
    }
  }
  throw new Error("Unable to complete this upload. Try again.");

  async function transferMissing(parts: UploadedPart[]) {
    const confirmed = new Set(parts.map(({ partNumber }) => partNumber));
    const sending = new Map<number, number>();
    let verified = parts.reduce((total, part) => total + part.size, 0);
    const baseline = verified;
    const started = performance.now();
    const missing = Array.from({ length: partCount }, (_, index) => index + 1).filter((number) => !confirmed.has(number));
    const control = new AbortController();
    const partSignal = AbortSignal.any([signal, control.signal]);
    let cursor = 0;
    let firstError: unknown;
    let lastReport = 0;
    function report(force = false) {
      const now = performance.now();
      if (!force && now - lastReport < 100) return;
      lastReport = now;
      const uploaded = verified + [...sending.values()].reduce((sum, count) => sum + count, 0);
      const speed = (uploaded - baseline) / Math.max((now - started) / 1000, .25);
      callbacks.progress({ uploaded, verified, completed: [...confirmed], sending: [...sending.keys()], speed });
    }
    report(true);

    async function worker() {
      for (let number = missing[cursor++]; number !== undefined; number = missing[cursor++]) {
        partSignal.throwIfAborted();
        const start = (number - 1) * chunkSize;
        const part = file.slice(start, start + chunkSize);
        const etag = await retryUpload(async () => {
          sending.set(number, 0);
          report(true);
          const signed = await api.presign(id, number, partSignal);
          if (signed.method !== "PUT" || signed.partNumber !== number || signed.size !== part.size) {
            throw new Error("Storage returned an unexpected part size. Retry the upload.");
          }
          return put(signed.url, part, partSignal, (size) => { sending.set(number, Math.min(size, part.size)); report(); });
        }, partSignal, delay);
        // A failed acknowledgment retries metadata only. A later status read can still discover the part.
        await retryUpload(() => api.acknowledge(id, { partNumber: number, etag, size: part.size }, partSignal), partSignal, delay);
        sending.delete(number);
        confirmed.add(number);
        verified += part.size;
        report(true);
      }
    }

    await Promise.all(Array.from({ length: Math.min(partWorkers, missing.length) }, async () => {
      try { await worker(); } catch (error) {
        firstError ??= error;
        control.abort(error);
      }
    }));
    signal.throwIfAborted();
    if (control.signal.aborted) throw firstError ?? control.signal.reason;
  }
}
