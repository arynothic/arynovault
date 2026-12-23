"use client";

import type { ShareRedemption } from "@cloudvault/shared";
import { ChevronLeft, ChevronRight, Download, File, Folder, Link2 } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { formatBytes } from "../../lib/format";
import { browserApi, RequestError } from "../../lib/http";
import { openDownload } from "../../lib/object-access";
import { shareSignIn, shareToken } from "../../lib/share-link";

const PreviewContent = dynamic(() => import("../preview/preview-content").then((module) => module.PreviewContent), {
  ssr: false, loading: () => <p className="preview-fallback" role="status">Loading preview…</p>,
});
const subscribe = (callback: () => void) => {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
};

type Selection = { path: { id?: string; name: string }[]; cursor?: string };
const root: Selection = { path: [{ name: "Shared files" }] };

function RedeemedShare({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const [selection, setSelection] = useState(root);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ selection: Selection; revision: number; data?: ShareRedemption; error?: RequestError } | null>(null);
  const [downloadError, setDownloadError] = useState("");
  const [downloading, setDownloading] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const focusAfterLoad = useRef(false);
  const { path, cursor } = selection;
  const itemId = path.at(-1)?.id;
  const current = result?.selection === selection && result.revision === revision ? result : null;
  const data = current?.data;
  const challenge = current?.error?.detail?.code;

  useEffect(() => {
    const controller = new AbortController();
    void browserApi<ShareRedemption>("shares/redeem", {
      method: "POST", signal: controller.signal, body: {
        token, action: cursor ? "browse" : "preview", ...(password ? { password } : {}),
        ...(itemId ? { itemId } : {}), ...(cursor ? { after: cursor } : {}),
      },
    }).then(
      (data) => { if (!controller.signal.aborted) setResult({ selection, revision, data }); },
      (failure: unknown) => { if (!controller.signal.aborted) setResult({
        selection, revision, error: failure instanceof RequestError ? failure : new RequestError(503),
      }); },
    );
    return () => controller.abort();
  }, [cursor, itemId, password, revision, selection, token]);

  useEffect(() => {
    if (!current) return;
    if (passwordInput.current) passwordInput.current.focus();
    else if (focusAfterLoad.current) heading.current?.focus();
    focusAfterLoad.current = false;
  }, [current]);

  function select(next: Selection) {
    focusAfterLoad.current = true;
    setDownloadError("");
    setSelection(next);
  }
  const refresh = () => setRevision((value) => value + 1);

  function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("password");
    if (typeof value === "string" && value) { focusAfterLoad.current = true; setPassword(value); refresh(); }
  }

  async function download() {
    if (downloading) return;
    setDownloading(true);
    setDownloadError("");
    try {
      const response = await browserApi<ShareRedemption>("shares/redeem", {
        method: "POST", body: { token, action: "download", ...(itemId ? { itemId } : {}), ...(password ? { password } : {}) },
      });
      if (!response.access) throw new Error("This file is unavailable for download.");
      openDownload(response.access);
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : "Unable to download this file. Try again.");
    } finally { setDownloading(false); }
  }

  if (!current) return <section className="empty-state" aria-busy="true"><h1>Shared files</h1><p role="status">Opening share…</p></section>;
  if (challenge === "SHARE_PASSWORD_REQUIRED" || challenge === "SHARE_PASSWORD_INVALID") return <section className="empty-state share-empty">
    <div className="empty-icon"><Link2 size={25} aria-hidden="true" /></div><h1>Password required</h1>
    <form className="inline-form" onSubmit={unlock}>
      <label className="field">Share link password <input ref={passwordInput} name="password" type="password" required maxLength={128}
        autoComplete="current-password" aria-invalid={challenge === "SHARE_PASSWORD_INVALID"}
        aria-describedby={challenge === "SHARE_PASSWORD_INVALID" ? "share-password-error" : undefined} /></label>
      {challenge === "SHARE_PASSWORD_INVALID" && <p id="share-password-error" className="field-error">Check the link password and try again.</p>}
      <button type="submit" className="button button-primary">Open share</button>
    </form>
  </section>;
  if (!data) return <section className="empty-state share-empty">
    <div className="empty-icon"><Link2 size={25} aria-hidden="true" /></div><h1 ref={heading} tabIndex={-1}>Share unavailable</h1>
    <p role="status">{challenge === "NOT_FOUND" && path.length === 1
      ? "Ask the person who shared this item for a new link."
      : current.error?.message ?? "Unable to open the share. Try again."}</p>
    {challenge === "FORBIDDEN" || challenge === "UNAUTHENTICATED"
      ? <a className="button button-primary" href={shareSignIn(token)}>Sign in</a>
      : challenge !== "NOT_FOUND" && <button type="button" className="button" onClick={refresh}>Try again</button>}
    {path.length > 1 && <button type="button" className="button" onClick={() => select(root)}>Open shared root</button>}
  </section>;

  const { item, scope } = data;
  return <>
    {path.length > 1 && <nav className="breadcrumbs" aria-label="Shared folder path">
      {path.map((step, index) => index === path.length - 1 ? <span key={step.id} aria-current="page"><bdi>{step.name}</bdi></span>
        : <span className="breadcrumb-part" key={step.id ?? "root"}><button type="button" className="text-action" onClick={() => select({ path: path.slice(0, index + 1) })}><bdi>{step.name}</bdi></button>
          <ChevronRight size={14} aria-hidden="true" /></span>)}
    </nav>}
    <header className="workspace-heading">
      <div><h1 ref={heading} tabIndex={-1}><bdi>{item.name}</bdi></h1><p>{scope === "download" ? "Downloads allowed" : "Preview only"}</p></div>
      {item.kind === "file" && scope === "download" && <button className="button button-primary" type="button" disabled={downloading} onClick={() => void download()}><Download size={17} aria-hidden="true" /> Download</button>}
    </header>
    {downloadError && <p className="notice notice-error" role="alert">{downloadError}</p>}
    {item.kind === "folder" ? <>
      {data.children.length ? <ul className="shared-files">{data.children.map((child) => {
        const Glyph = child.kind === "folder" ? Folder : File;
        return <li key={child.id}>
          <button type="button" onClick={() => select({ path: [...(path.length === 1 ? [{ name: item.name }] : path), { id: child.id, name: child.name }] })}>
            <span className="file-glyph"><Glyph size={21} aria-hidden="true" /></span><strong><bdi>{child.name}</bdi></strong>
            {child.sizeBytes !== null && <span>{formatBytes(child.sizeBytes)}</span>}<ChevronRight size={17} aria-hidden="true" />
          </button>
        </li>;
      })}</ul> : <div className="empty-state"><h2>No items on this page</h2><p>Shared files will appear here when they are available.</p></div>}
      <div className="shared-pagination inline-actions">
        {cursor && <button type="button" className="button" onClick={() => select({ path })}><ChevronLeft size={16} aria-hidden="true" /> First page</button>}
        {data.nextAfter && <button type="button" className="button" onClick={() => select({ path, cursor: data.nextAfter ?? "" })}>Next page <ChevronRight size={16} aria-hidden="true" /></button>}
      </div>
    </> : <div className="shared-preview preview-stage">
      <PreviewContent asset={{
        name: item.name, kind: data.kind ?? "unsupported", access: data.access ?? null,
        sizeBytes: data.version?.sizeBytes ?? item.sizeBytes ?? "0", mimeType: data.version?.mimeType ?? item.mimeType ?? "application/octet-stream",
        truncated: data.truncated ?? false,
      }} refresh={refresh} {...(scope === "download" ? { download: () => void download() } : {})} />
    </div>}
  </>;
}

export function SharedView() {
  const fragment = useSyncExternalStore(subscribe, () => window.location.hash, () => null);
  const token = fragment ? shareToken(fragment) : null;
  return <main className="shared-main" id="main-content">
    {fragment === null ? <p role="status">Opening share…</p> : token ? <RedeemedShare key={token} token={token} /> :
      <section className="empty-state share-empty"><div className="empty-icon"><Link2 size={25} aria-hidden="true" /></div>
        <h1>Share link unavailable</h1><p>Open the full CloudVault link from the person who shared it.</p>
        <Link className="button" href="/drive">Open My Drive</Link></section>}
  </main>;
}
