"use client";

import { Check, ChevronDown, ChevronUp, CloudUpload, Pause, RotateCw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { formatBytes } from "../../lib/format";
import type { UploadEntry, UploadQueue } from "../../lib/uploads/queue";
import { Modal } from "../dialog";

const phaseNames = {
  queued: "Queued", uploading: "Uploading", paused: "Paused", recover: "Waiting for the original file", finalizing: "Finalizing",
  failed: "Needs attention", canceling: "Canceling", canceled: "Canceled", complete: "Complete",
} as const;

function transferred(entry: UploadEntry) {
  return entry.phase === "complete" ? entry.record.fingerprint.size : entry.progress.uploaded;
}

function meter(entry: UploadEntry) {
  const { size } = entry.record.fingerprint;
  return entry.phase === "complete" ? 100 : size ? Math.min(100, Math.floor(transferred(entry) * 100 / size)) : 0;
}

function Chunks({ entry }: { entry: UploadEntry }) {
  const count = entry.record.session?.partCount ?? 0;
  if (count === 0) return null;
  const bars = Math.min(32, count);
  const done = new Set(entry.progress.completed);
  const inFlight = new Set(entry.progress.sending);
  return <div className="upload-chunks" role="img" aria-label={`${done.size} of ${count} parts transferred`}>
    {Array.from({ length: bars }, (_, index) => {
      const from = Math.floor(index * count / bars) + 1;
      const through = Math.floor((index + 1) * count / bars);
      let complete = 0;
      let running = false;
      for (let part = from; part <= through; part++) {
        if (done.has(part)) complete++;
        if (inFlight.has(part)) running = true;
      }
      return <span key={index} data-chunk={complete === through - from + 1 ? "sent" : running || complete ? "partial" : "pending"} />;
    })}
  </div>;
}

function Entry({ entry, queue, confirm }: { entry: UploadEntry; queue: UploadQueue; confirm(entry: UploadEntry): void }) {
  const input = useRef<HTMLInputElement>(null);
  const { key, fingerprint, target } = entry.record;
  const done = entry.phase === "complete" || entry.phase === "canceled";
  const canPause = ["queued", "uploading", "finalizing"].includes(entry.phase);
  const elapsed = entry.progress.speed > 0 && entry.phase === "uploading" ? (fingerprint.size - transferred(entry)) / entry.progress.speed : 0;
  const remaining = elapsed >= 60 ? `${Math.ceil(elapsed / 60)} min left` : `${Math.ceil(elapsed)} sec left`;
  return <li className="upload-entry">
    <div className="upload-entry-top"><div><strong><bdi>{fingerprint.name}</bdi></strong><small><bdi>{target.label}</bdi></small></div>
      <span className="upload-phase" data-phase={entry.phase}>{entry.phase === "complete" && <Check size={14} aria-hidden="true" />}{phaseNames[entry.phase]}</span>
    </div>
    {!done && <>
      <progress className="upload-progress" max={100} value={meter(entry)} aria-label={`Progress for ${fingerprint.name}`} />
      <Chunks entry={entry} />
      <div className="upload-metrics"><span>{formatBytes(BigInt(transferred(entry)))} of {formatBytes(BigInt(fingerprint.size))}</span>
        {elapsed > 0 && <span>{formatBytes(BigInt(Math.floor(entry.progress.speed)))}/s · {remaining}</span>}</div>
    </>}
    {entry.error && <p className="field-error">{entry.error}</p>}
    <div className="upload-row-actions">
      {canPause && <button type="button" className="button" onClick={() => queue.pause(key)}><Pause size={14} aria-hidden="true" /> Pause</button>}
      {(entry.phase === "paused" || entry.phase === "failed") && <button type="button" className="button" onClick={() => void queue.resume(key)}>
        <RotateCw size={14} aria-hidden="true" /> {entry.expired ? "Restart" : entry.phase === "failed" ? "Retry" : "Resume"}
      </button>}
      {entry.phase === "recover" && <>
        <input ref={input} type="file" hidden onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void queue.reselect(key, file);
          event.currentTarget.value = "";
        }} />
        <button type="button" className="button" onClick={() => input.current?.click()}>Reselect file</button>
      </>}
      {!done && entry.phase !== "canceling" && <button type="button" className="button" onClick={() => confirm(entry)}>Cancel upload</button>}
      {done && <button type="button" className="button" onClick={() => queue.dismiss(key)}>Dismiss</button>}
    </div>
  </li>;
}

export function UploadManager({ queue, state, visible, changeVisibility, focusRequest }: {
  queue: UploadQueue; state: ReturnType<UploadQueue["snapshot"]>; visible: boolean; changeVisibility(open: boolean): void;
  focusRequest: number;
}) {
  const list = useId();
  const manager = useRef<HTMLElement>(null);
  const heading = useRef<HTMLButtonElement>(null);
  const [cancel, setCancel] = useState<UploadEntry | null>(null);
  useEffect(() => {
    if (focusRequest) heading.current?.focus({ preventScroll: true });
  }, [focusRequest]);
  useEffect(() => {
    if (!visible) return;
    function followFocus(event: FocusEvent) {
      if (event.target instanceof Node && !manager.current?.contains(event.target)) changeVisibility(false);
    }
    document.addEventListener("focusin", followFocus);
    return () => document.removeEventListener("focusin", followFocus);
  }, [visible, changeVisibility]);
  const transfers = state.entries.filter(({ phase }) => phase !== "canceled");
  const pending = transfers.filter(({ phase }) => phase !== "complete").length;
  const total = transfers.reduce((sum, entry) => sum + entry.record.fingerprint.size, 0);
  const written = transfers.reduce((sum, entry) => sum + transferred(entry), 0);
  const progressValue = total ? Math.min(100, Math.floor(written * 100 / total)) : pending ? 0 : 100;

  return <aside ref={manager} className="upload-manager" aria-label="Upload manager" onKeyDown={(event) => {
    if (event.key !== "Escape" || cancel || !visible) return;
    event.preventDefault();
    changeVisibility(false);
    heading.current?.focus();
  }}>
    <button ref={heading} className="upload-manager-heading" type="button" aria-expanded={visible} aria-controls={list} onClick={() => changeVisibility(!visible)}>
      <CloudUpload size={21} aria-hidden="true" /><strong>Uploads</strong>{pending > 0 && <span>{pending} pending</span>}
      {visible ? <ChevronDown size={19} aria-hidden="true" /> : <ChevronUp size={19} aria-hidden="true" />}
    </button>
    <div id={list} hidden={!visible} className="upload-panel">
      {transfers.length > 0 && <progress className="upload-progress upload-overall" max={100} value={progressValue} aria-label="Overall upload progress" />}
      {state.persistenceWarning && <p className="notice in-upload">Upload recovery storage is unavailable. Keep this tab open while transferring files.</p>}
      {state.entries.length ? <ul className="upload-list" aria-label="File transfers">
        {state.entries.map((entry) => <Entry key={entry.record.key} entry={entry} queue={queue} confirm={setCancel} />)}
      </ul> : <p className="in-upload">Files will appear here when you add them from your drive.</p>}
    </div>
    {cancel && <Modal title="Cancel upload" close={() => setCancel(null)}>
      <p className="dialog-copy">Cancel the upload of <strong><bdi>{cancel.record.fingerprint.name}</bdi></strong> and discard its transferred parts?</p>
      <div className="modal-actions"><button className="button" type="button" data-dialog-focus onClick={() => setCancel(null)}>Keep upload</button>
        <button className="button button-danger" type="button" onClick={() => { setCancel(null); void queue.cancel(cancel.record.key); }}>Cancel upload</button></div>
    </Modal>}
  </aside>;
}
