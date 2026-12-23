"use client";

import type { DriveItem, FileVersion, RestoreResponse, VersionHistory } from "@cloudvault/shared";
import { Download, Eye, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatBytes, formatDate } from "../../lib/format";
import { browserApi } from "../../lib/http";
import { useResource } from "../../lib/use-resource";
import { UploadPicker } from "../uploads/upload-provider";

type PendingRestore = { versionId: string; requestId: string; restoreId?: string };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function readRestore(key: string): PendingRestore | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null") as PendingRestore | null;
    return value && uuid.test(value.versionId) && uuid.test(value.requestId) && (!value.restoreId || uuid.test(value.restoreId)) ? value : null;
  } catch { return null; }
}

export function VersionPanel({ item, actorId, selected, pick, download, changed, revision, initialUpload, viewUploads }: {
  item: DriveItem; actorId: string; selected: string | null; pick(version: FileVersion): void;
  download(versionId: string): void; changed(): void; revision: number; initialUpload: boolean; viewUploads(): void;
}) {
  const prefix = `files/${item.id}`;
  const storageKey = `cloudvault:restore:${actorId}:${item.id}`;
  const [before, setBefore] = useState<number | null>(null);
  const [retried, setRetried] = useState(0);
  const history = useResource<VersionHistory>(`${prefix}/versions?limit=20${before ? `&before=${before}` : ""}`, revision + retried);
  const [showUpload, setShowUpload] = useState(initialUpload);
  const [changeNote, setChangeNote] = useState("");
  const [pending, setPending] = useState(() => readRestore(storageKey));
  const [choice, setChoice] = useState<{ action: "restore" | "delete"; version: FileVersion } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const confirmation = Boolean(choice);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { if (confirmation) confirmButton.current?.focus(); }, [confirmation]);

  function remember(next: PendingRestore | null) {
    setPending(next);
    try {
      if (next) sessionStorage.setItem(storageKey, JSON.stringify(next));
      else sessionStorage.removeItem(storageKey);
    } catch { /* The request ID stays in memory for retries in this tab. */ }
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try { await action(controller.signal); }
    catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Unable to update version history. Try again.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function restore(attempt: PendingRestore) {
    remember(attempt);
    void run(async (signal) => {
      setNotice("Restoring version…");
      for (;;) {
        const result = await browserApi<RestoreResponse>(`${prefix}/versions/${attempt.versionId}/restore`, {
          method: "POST", body: { requestId: attempt.requestId }, signal, timeoutMs: 130_000,
        });
        signal.throwIfAborted();
        if (result.state === "completed") {
          remember(null);
          setBefore(null);
          setNotice("Version restored as the latest version.");
          changed();
          return;
        }
        remember({ ...attempt, restoreId: result.restoreId });
        setNotice(`Copied ${result.completedParts} of ${result.totalParts} parts.`);
      }
    });
  }

  function act() {
    if (!choice) return;
    setChoice(null);
    if (choice.action === "restore") {
      restore({ versionId: choice.version.id, requestId: crypto.randomUUID() });
    } else {
      void run(async (signal) => {
        const response = await browserApi<{ status: "purge_pending" } | undefined>(`${prefix}/versions/${choice.version.id}`, { method: "DELETE", signal });
        setBefore(null);
        setNotice(response ? "Version removed. Storage cleanup is pending." : "Version permanently deleted.");
        changed();
      });
    }
  }

  return <section className="inspector-section" aria-label="Version history">
    {item.permission !== "viewer" && <>
      <button className="button" type="button" aria-expanded={showUpload} onClick={() => setShowUpload(!showUpload)}>Upload new version</button>
      {showUpload && <div className="inline-form">
        <label className="field">Change note <input value={changeNote} onChange={(event) => setChangeNote(event.currentTarget.value)} maxLength={500} placeholder="Optional" /></label>
        <UploadPicker target={{ parentId: null, fileId: item.id, label: item.name, ...(changeNote.trim() ? { changeNote: changeNote.trim() } : {}) }}
          label="Choose file" multiple={false} onAdded={viewUploads} />
      </div>}
    </>}
    {pending && <div className="notice">
      <p>{busy ? notice : error ? "The restore needs attention." : "A version restore is waiting to finish."}</p>
      <div className="inline-actions">
        {!busy && <button className="button" type="button" onClick={() => restore(pending)}>Continue restore</button>}
        {!busy && pending.restoreId && <button className="button" type="button" onClick={() => void run(async (signal) => {
          await browserApi(`${prefix}/restores/${pending.restoreId}`, { method: "DELETE", signal });
          remember(null);
          setNotice("Restore canceled.");
          changed();
        })}>Cancel restore</button>}
        {!busy && !pending.restoreId && error && <button className="button" type="button" onClick={() => { remember(null); setNotice(""); setError(""); }}>Dismiss restore</button>}
      </div>
    </div>}
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <p className="sr-only" role="status">{notice}</p>
    {!pending && notice && <p className="subtle-copy">{notice}</p>}
    {choice && <div className="notice version-confirm">
      <p>{choice.action === "restore"
        ? `Restore version ${choice.version.versionNumber} as the latest? Existing versions stay available and the copy uses ${formatBytes(choice.version.sizeBytes)} of storage.`
        : `Permanently delete version ${choice.version.versionNumber}? This version cannot be recovered.`}</p>
      <div className="inline-actions">
        <button className="button" type="button" ref={confirmButton} onClick={() => setChoice(null)}>Keep versions</button>
        <button className={`button ${choice.action === "delete" ? "button-danger" : "button-primary"}`} type="button" onClick={act}>{choice.action === "delete" ? "Delete version" : "Restore version"}</button>
      </div>
    </div>}
    {history.loading && <p role="status">Loading versions…</p>}
    {history.error && <div className="notice notice-error"><p>{history.error}</p><button className="button" type="button" onClick={() => setRetried(retried + 1)}>Retry</button></div>}
    {history.data && <>
      <dl className="version-cost"><div><dt>Current</dt><dd>{formatBytes(history.data.currentBytes)}</dd></div>
        <div><dt>Version history</dt><dd>{formatBytes(history.data.historyBytes)}</dd></div></dl>
      <ol className="version-list">{history.data.items.map((version) => <li key={version.id} data-selected={selected === version.id || (!selected && version.current)}>
        <div className="version-title"><strong>Version {version.versionNumber}</strong>{version.current && <span className="badge">Current</span>}</div>
        <p>{formatBytes(version.sizeBytes)} · <time dateTime={version.createdAt}>{formatDate(version.createdAt)}</time> · {version.uploaderId === actorId ? "You" : "Drive member"}</p>
        <p><bdi>{version.mimeType}</bdi></p>
        {version.changeNote && <p><bdi>{version.changeNote}</bdi></p>}
        <div className="inline-actions">
          <button className="icon-button" type="button" aria-label={`Preview version ${version.versionNumber}`} onClick={() => pick(version)}><Eye size={17} aria-hidden="true" /></button>
          <button className="icon-button" type="button" aria-label={`Download version ${version.versionNumber}`} onClick={() => download(version.id)}><Download size={17} aria-hidden="true" /></button>
          {!version.current && item.permission !== "viewer" && <button className="icon-button" type="button" disabled={Boolean(pending) || busy} aria-label={`Restore version ${version.versionNumber}`} onClick={() => setChoice({ action: "restore", version })}><RotateCcw size={16} aria-hidden="true" /></button>}
          {!version.current && item.permission === "owner" && <button className="icon-button menu-danger" type="button" disabled={busy} aria-label={`Delete version ${version.versionNumber}`} onClick={() => setChoice({ action: "delete", version })}><Trash2 size={16} aria-hidden="true" /></button>}
        </div>
      </li>)}</ol>
      {!history.data.items.length && <p className="subtle-copy">No versions on this page.</p>}
      <div className="inline-actions">
        {before && <button className="button" type="button" onClick={() => setBefore(null)}>Latest versions</button>}
        {history.data.nextBefore && <button className="button" type="button" onClick={() => setBefore(history.data?.nextBefore ?? null)}>Older versions</button>}
      </div>
    </>}
  </section>;
}
