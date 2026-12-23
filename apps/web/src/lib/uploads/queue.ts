import type { UploadResult } from "@cloudvault/shared";
import { RequestError } from "../http";
import { indexedRecovery, type Recovery, type RecoveryStore } from "./recovery";
import { fingerprint, matchesFile, retryUpload, transferUpload, uploadApi,
  type Session, type Target, type TransferProgress } from "./transfer";

export type UploadPhase = "queued" | "uploading" | "paused" | "recover" | "finalizing" | "failed" | "canceling" | "canceled" | "complete";
export type UploadEntry = { record: Recovery; phase: UploadPhase; result?: UploadResult; error?: string; expired?: boolean; progress: TransferProgress };
type Snapshot = { entries: UploadEntry[]; notice: string; persistenceWarning: boolean; revision: number };
type Work = typeof transferUpload;
type Exclusive = (key: string, task: () => Promise<void>) => Promise<void>;
const noProgress: TransferProgress = { uploaded: 0, verified: 0, completed: [], sending: [], speed: 0 };
export const initialUploads: Snapshot = { entries: [], notice: "", persistenceWarning: false, revision: 0 };

async function browserLock(key: string, task: () => Promise<void>) {
  if (!navigator.locks) return task();
  await navigator.locks.request(`cloudvault-upload:${key}`, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new Error("This upload is being managed in another tab. Retry here when that tab finishes.");
    await task();
  });
}

/** One active file owns the parallel part workers. Pausing or canceling drains them before the next file starts. */
export class UploadQueue {
  private state = initialUploads;
  private readonly listeners = new Set<() => void>();
  private readonly files = new Map<string, File>();
  private active: { key: string; controller: AbortController } | null = null;
  private loaded?: Promise<void>;
  private running = false;

  constructor(private readonly actorId: string, private readonly store: RecoveryStore = indexedRecovery(),
    private readonly transfer: Work = transferUpload, private readonly api = uploadApi, private readonly exclusive: Exclusive = browserLock) {}

  snapshot = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  start() { this.running = true; void this.load().then(() => this.drain()); }

  stop() { this.running = false; this.active?.controller.abort(); }

  private publish(change: Partial<Snapshot>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  private entry(key: string) { return this.state.entries.find((entry) => entry.record.key === key); }

  private update(key: string, change: Partial<UploadEntry>, notice?: string) {
    this.publish({ entries: this.state.entries.map((entry) => entry.record.key === key ? { ...entry, ...change } : entry),
      ...(notice === undefined ? {} : { notice }) });
  }

  private load() {
    return this.loaded ??= this.store.load(this.actorId).then((records) => {
      const entries = records.map((record): UploadEntry => ({ record, phase: record.cancelRequested ? "canceling" : "recover", progress: noProgress }));
      this.publish({ entries, notice: entries.length ? "Interrupted uploads are available to resume." : "" });
    }).catch(() => this.publish({ persistenceWarning: true }));
  }

  private persist(record: Recovery) { return this.store.put(record).catch(() => this.publish({ persistenceWarning: true })); }
  private forget(key: string) { return this.store.remove(key).catch(() => this.publish({ persistenceWarning: true })); }

  async add(files: readonly File[], target: Target) {
    await this.load();
    for (const file of files) {
      const identity = await fingerprint(file);
      const recovery = this.state.entries.find(({ record, phase }) => phase === "recover" && !record.cancelRequested
        && record.target.parentId === target.parentId && record.target.fileId === target.fileId && matchesFile(record.fingerprint, identity));
      if (recovery) {
        this.attach(recovery, file);
        continue;
      }
      const requestId = crypto.randomUUID();
      const record: Recovery = { key: `${this.actorId}:${requestId}`, actorId: this.actorId, requestId,
        fingerprint: identity, target, session: null, started: false, cancelRequested: false };
      await this.persist(record);
      this.files.set(record.key, file);
      this.publish({ entries: [...this.state.entries, { record, phase: "queued", progress: noProgress }], notice: `${file.name} added to uploads.` });
      this.drain();
    }
  }

  async reselect(key: string, file: File) {
    const entry = this.entry(key);
    if (!entry || entry.phase !== "recover") return;
    const identity = await fingerprint(file).catch(() => null);
    if (!identity || !matchesFile(entry.record.fingerprint, identity)) {
      this.update(key, { error: `Select the original ${entry.record.fingerprint.name} to resume.` }, "The selected file does not match the interrupted upload.");
      return;
    }
    if (this.entry(key)?.phase === "recover") this.attach(entry, file);
  }

  private attach(entry: UploadEntry, file: File) {
    this.files.set(entry.record.key, file);
    this.update(entry.record.key, { phase: "queued", error: "" }, `Resuming ${file.name}.`);
    this.drain();
  }

  pause(key: string) {
    const entry = this.entry(key);
    if (!entry || !["queued", "uploading", "finalizing"].includes(entry.phase)) return;
    this.update(key, { phase: "paused", progress: { ...entry.progress, uploaded: entry.progress.verified, sending: [], speed: 0 } }, `${entry.record.fingerprint.name} paused.`);
    if (this.active?.key === key) this.active.controller.abort();
  }

  async resume(key: string) {
    const entry = this.entry(key);
    if (!entry || !["paused", "failed"].includes(entry.phase)) return;
    if (entry.record.cancelRequested) {
      this.update(key, { phase: "canceling", error: "" });
    } else if (!this.files.has(key)) {
      this.update(key, { phase: "recover", error: "" });
    } else if (entry.expired) {
      const file = this.files.get(key);
      if (!file) return;
      await this.forget(key);
      if (this.entry(key)?.phase !== "failed") return;
      this.files.delete(key);
      this.publish({ entries: this.state.entries.filter((current) => current.record.key !== key) });
      await this.add([file], entry.record.target).catch(() => {
        this.publish({ entries: [...this.state.entries, { ...entry, error: "Unable to read this file. Select the original file again.", phase: "recover" }] });
      });
    } else {
      this.update(key, { phase: "queued", error: "" });
    }
    this.drain();
  }

  async cancel(key: string) {
    const entry = this.entry(key);
    if (!entry || ["complete", "canceling", "canceled"].includes(entry.phase)) return;
    const inflight = this.active?.key === key ? this.active.controller : null;
    const record = { ...entry.record, cancelRequested: true };
    this.update(key, { record, phase: "canceling", error: "" });
    await this.persist(record);
    inflight?.abort();
    this.drain();
  }

  dismiss(key: string) {
    if (!["canceled", "complete"].includes(this.entry(key)?.phase ?? "")) return;
    this.publish({ entries: this.state.entries.filter((entry) => entry.record.key !== key) });
  }

  private drain() {
    if (!this.running || this.active) return;
    const next = this.state.entries.find(({ phase }) => phase === "canceling") ?? this.state.entries.find(({ phase }) => phase === "queued");
    if (!next) return;
    const controller = new AbortController();
    const key = next.record.key;
    this.active = { key, controller };
    void this.exclusive(key, () => this.run(next, controller.signal)).catch((error: unknown) => {
      const current = this.entry(key);
      if (controller.signal.aborted || !current || current.phase === "paused" || current.phase === "canceled") return;
      const message = error instanceof Error ? error.message : "Unable to complete the upload. Try again.";
      this.update(key, { phase: "failed", error: message, progress: { ...current.progress, speed: 0, sending: [] },
        expired: error instanceof RequestError && error.detail?.code === "UPLOAD_EXPIRED" }, `${current.record.fingerprint.name} needs attention.`);
    }).finally(() => {
      this.active = null;
      this.drain();
    });
  }

  private async run(entry: UploadEntry, signal: AbortSignal) {
    signal.throwIfAborted();
    const { key, fingerprint } = entry.record;
    if (entry.phase === "canceling") {
      if (entry.record.started) {
        const call = <T>(fn: () => Promise<T>) => retryUpload(fn, signal);
        let id = entry.record.session?.id;
        try {
          if (!id) {
            const status = await call(() => this.api.init(entry.record, signal));
            if (status.result) return this.complete(key, status.result);
            id = status.id;
          }
          const sessionId = id;
          await call(() => this.api.abort(sessionId, signal));
        } catch (error) {
          if (error instanceof RequestError && error.detail?.code === "UPLOAD_STATE_CONFLICT" && id) {
            const sessionId = id;
            const status = await call(() => this.api.status(sessionId, signal));
            if (status.result) return this.complete(key, status.result);
          }
          const initRejected = !id && error instanceof RequestError && [400, 409, 410, 413].includes(error.status)
            && error.detail?.code !== "UPLOAD_BUSY";
          if (!(error instanceof RequestError && error.status === 404) && !initRejected) throw error;
        }
      }
      this.files.delete(key);
      await this.forget(key);
      this.update(key, { phase: "canceled", progress: noProgress }, `${fingerprint.name} canceled.`);
      this.publish({ revision: this.state.revision + 1 });
      return;
    }

    const file = this.files.get(key);
    if (!file) { this.update(key, { phase: "recover" }); return; }
    if (this.entry(key)?.phase !== "queued") return;
    const started = { ...entry.record, started: true };
    this.update(key, { record: started, phase: "uploading", expired: false }, `Uploading ${fingerprint.name}.`);
    await this.persist(started);
    signal.throwIfAborted();
    const result = await this.transfer(started, file, signal, {
      remember: async (session: Session) => {
        const current = this.entry(key)?.record ?? started;
        const next = { ...current, session };
        this.update(key, { record: next });
        await this.persist(next);
        this.publish({ revision: this.state.revision + 1 });
      },
      progress: (progress) => { if (this.entry(key)?.phase === "uploading") this.update(key, { progress }); },
      finalizing: () => {
        const current = this.entry(key);
        if (current?.phase === "uploading") this.update(key, { phase: "finalizing", progress: { ...current.progress, speed: 0 } });
      },
    });
    await this.complete(key, result);
  }

  private async complete(key: string, result: UploadResult) {
    const entry = this.entry(key);
    if (!entry) return;
    this.files.delete(key);
    await this.forget(key);
    this.update(key, { phase: "complete", error: "", result }, `${entry.record.fingerprint.name} uploaded.`);
    this.publish({ revision: this.state.revision + 1 });
  }
}
