"use client";

import { Upload, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { initialUploads, UploadQueue } from "../../lib/uploads/queue";
import type { Target } from "../../lib/uploads/transfer";
import { UploadManager } from "./upload-manager";

type UploadActions = {
  queue: UploadQueue;
  add(files: File[], target: Target): void;
  open(): void;
};

const Context = createContext<UploadActions | null>(null);

export function useUploads() { return useContext(Context); }

export function useUploadValue<T>(select: (snapshot: ReturnType<UploadQueue["snapshot"]>) => T): T {
  const queue = useUploads()?.queue;
  return useSyncExternalStore(queue?.subscribe ?? (() => () => undefined), () => select(queue?.snapshot() ?? initialUploads), () => select(initialUploads));
}

export function UploadProvider({ actorId, children }: { actorId: string; children: ReactNode }) {
  const router = useRouter();
  const [queue] = useState(() => new UploadQueue(actorId));
  const [visible, setVisible] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [error, setError] = useState("");
  const state = useSyncExternalStore(queue.subscribe, queue.snapshot, () => initialUploads);
  const revision = useRef(0);
  useEffect(() => { queue.start(); return () => queue.stop(); }, [queue]);
  useEffect(() => {
    if (state.revision === revision.current) return;
    revision.current = state.revision;
    router.refresh();
  }, [router, state.revision]);

  const context = useMemo<UploadActions>(() => ({
    queue, open() {
      setVisible(true);
      setFocusRequest((value) => value + 1);
    },
    add(files: File[], target: Target) {
      if (!files.length) return;
      setError("");
      setVisible(true);
      void queue.add(files, target).catch(() => setError("Unable to read one of the selected files. Select it again."));
    },
  }), [queue]);
  return <Context.Provider value={context}>
    {children}
    <div className="sr-only" role="status">{state.notice}</div>
    {(visible || focusRequest > 0 || state.entries.length > 0) && <UploadManager queue={queue} state={state} visible={visible}
      changeVisibility={setVisible} focusRequest={focusRequest} />}
    {error && <div className="toast" role="alert">{error}<button className="icon-button" type="button" onClick={() => setError("")} aria-label="Dismiss upload error"><X size={17} aria-hidden="true" /></button></div>}
  </Context.Provider>;
}

export function UploadPicker({ target, multiple = true, label = "Upload files", primary = true, onAdded }: {
  target: Target; multiple?: boolean; label?: string; primary?: boolean; onAdded?: () => void;
}) {
  const uploads = useUploads();
  const input = useRef<HTMLInputElement>(null);
  if (!uploads) return null;
  return <>
    <input type="file" hidden ref={input} multiple={multiple} onChange={(event) => {
      const files = Array.from(event.currentTarget.files ?? []);
      if (files.length) {
        uploads.add(files, target);
        onAdded?.();
      }
      event.currentTarget.value = "";
    }} />
    <button type="button" className={`button${primary ? " button-primary" : ""}`} onClick={() => input.current?.click()}>
      <Upload size={17} aria-hidden="true" />{label}
    </button>
  </>;
}

export function UploadsShortcut() {
  const uploads = useUploads();
  return uploads ? <button type="button" className="icon-button" aria-label="Open upload manager" onClick={uploads.open}>
    <Upload size={19} aria-hidden="true" />
  </button> : null;
}

export function RecoveryBanner() {
  const uploads = useUploads();
  const interrupted = useUploadValue((state) => state.entries.some((entry) => entry.phase === "recover"));
  if (!interrupted) return null;
  return <div className="notice recovery-notice"><div><strong>Interrupted uploads</strong><span>Reselect the original files to continue from the verified parts.</span></div>
    <button type="button" className="button" onClick={uploads?.open}>Review uploads</button>
  </div>;
}
