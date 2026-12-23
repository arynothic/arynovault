"use client";

import type { CursorPage, DriveItem, FilePreview, ItemActivityEvent, ObjectAccess } from "@cloudvault/shared";
import { Download } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { activityLabels } from "../../lib/activity";
import { exactBytes, formatBytes, formatDate } from "../../lib/format";
import { browserApi } from "../../lib/http";
import { openDownload } from "../../lib/object-access";
import { useResource } from "../../lib/use-resource";
import { Modal } from "../dialog";
import { useUploadValue } from "../uploads/upload-provider";
import { PreviewContent } from "./preview-content";
import { VersionPanel } from "./version-panel";

const tabs = { details: "Details", versions: "Version history", activity: "Activity" } as const;
type Tab = keyof typeof tabs;
const actors = { you: "You", member: "Drive member", system: "CloudVault" } as const;

function ItemActivity({ itemId, revision }: { itemId: string; revision: number }) {
  const [cursor, setCursor] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const url = `drive/items/${itemId}/activity?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
  const { data, loading, error } = useResource<CursorPage<ItemActivityEvent>>(url, revision + retry);
  return <section className="inspector-section" aria-label="File activity">
    {loading && <p role="status">Loading activity…</p>}
    {error && <div className="notice notice-error"><p>{error}</p><button className="button" type="button" onClick={() => setRetry(retry + 1)}>Retry</button></div>}
    {data?.items.length ? <ol className="version-list">{data.items.map((event) => <li key={event.id}>
      <strong>{activityLabels[event.action]}</strong>
      <p>{actors[event.actor]} · <time dateTime={event.occurredAt}>{formatDate(event.occurredAt)}</time>{event.versionNumber && ` · Version ${event.versionNumber}`}</p>
    </li>)}</ol> : data && <p className="subtle-copy">No activity on this page.</p>}
    <div className="inline-actions">
      {cursor && <button className="button" type="button" onClick={() => setCursor(null)}>Latest activity</button>}
      {data?.nextCursor && <button className="button" type="button" onClick={() => setCursor(data.nextCursor)}>Older activity</button>}
    </div>
  </section>;
}

function Details({ preview }: { preview: FilePreview }) {
  const { version } = preview;
  const dimensions = typeof version.metadata.width === "number" && typeof version.metadata.height === "number"
    ? `${version.metadata.width} × ${version.metadata.height}` : null;
  return <dl className="detail-list inspector-details">
    <div><dt>Type</dt><dd><bdi>{version.mimeType}</bdi></dd></div>
    <div><dt>Size</dt><dd title={exactBytes(version.sizeBytes)}>{formatBytes(version.sizeBytes)}</dd></div>
    <div><dt>Uploaded</dt><dd><time dateTime={version.createdAt}>{formatDate(version.createdAt)}</time></dd></div>
    <div><dt>Version</dt><dd>{version.versionNumber}{version.current ? " · Current" : ""}</dd></div>
    <div><dt>Processing</dt><dd>{version.processingStatus === "ready" ? "Ready" : version.processingStatus === "pending" ? "Pending"
      : version.processingError === "integrity_mismatch" ? "Checksum mismatch" : "Processing failed"}</dd></div>
    {dimensions && <div><dt>Dimensions</dt><dd>{dimensions}</dd></div>}
    {version.changeNote && <div><dt>Change note</dt><dd><bdi>{version.changeNote}</bdi></dd></div>}
    <div><dt>SHA-256</dt><dd>{version.sha256 ? <code>{version.sha256}</code> : "Unavailable"}</dd></div>
  </dl>;
}

export default function FileInspector({ item, actorId, initial, close }: {
  item: DriveItem; actorId: string; initial: Tab | "upload-version"; close(): void;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>(initial === "upload-version" ? "versions" : initial);
  const [selected, setSelected] = useState<string | null>(null);
  const [revisions, setRevisions] = useState(0);
  const [retry, setRetry] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const latestUpload = useUploadValue((state) => state.entries.reduce((versionId, entry) =>
    entry.result?.fileId === item.id ? entry.result.versionId : versionId, ""));
  const [uploadRefresh, setUploadRefresh] = useState({ latestUpload, count: 0 });
  if (latestUpload && latestUpload !== uploadRefresh.latestUpload) {
    setUploadRefresh({ latestUpload, count: uploadRefresh.count + 1 });
  }
  const revision = revisions + uploadRefresh.count;
  const resource = `files/${item.id}/preview${selected ? `?versionId=${selected}` : ""}`;
  const { data, loading, error } = useResource<FilePreview>(resource, revision + retry);

  async function download(id: string | null) {
    if (downloading) return;
    setDownloading(true);
    setDownloadError("");
    try {
      openDownload(await browserApi<ObjectAccess>(`files/${item.id}/download${id ? `?versionId=${id}` : ""}`));
    } catch (failure) {
      setDownloadError(failure instanceof Error ? failure.message : "Unable to download this version. Try again.");
    } finally { setDownloading(false); }
  }

  function changed() {
    setSelected(null);
    setRevisions((value) => value + 1);
    router.refresh();
  }

  const refresh = () => setRetry((value) => value + 1);
  return <Modal title={item.name} close={close} wide>
    <div className="inspector-grid">
      <section className="inspector-preview" aria-label="File preview">
        <div className="preview-toolbar">
          <span role="status">{data ? `Version ${data.version.versionNumber}${data.version.current ? " · Current" : ""}` : "File preview"}</span>
          <div className="inline-actions">
            {selected && <button className="button" type="button" onClick={() => setSelected(null)}>Current version</button>}
            <button className="button" type="button" disabled={downloading} onClick={() => void download(selected)}><Download size={16} aria-hidden="true" /> Download</button>
          </div>
        </div>
        {downloadError && <p role="alert" className="notice notice-error">{downloadError}</p>}
        <div className="preview-stage">
          {loading && !data && <p className="preview-fallback" role="status">Loading preview…</p>}
          {error && <div className="preview-fallback" role="alert"><p>{error}</p><button className="button" type="button" onClick={refresh}>Retry preview</button></div>}
          {data && <PreviewContent key={data.version.id} asset={{
            name: data.name, kind: data.kind, access: data.access, mimeType: data.version.mimeType,
            sizeBytes: data.version.sizeBytes, truncated: data.truncated, thumbnail: data.thumbnail,
          }} refresh={refresh} download={() => void download(selected)} />}
        </div>
      </section>
      <aside className="inspector-side" aria-label="File information">
        <div className="inspector-tabs" role="group" aria-label="File information views">
          {(Object.entries(tabs) as [Tab, string][]).map(([value, label]) => <button className="button" type="button" aria-pressed={tab === value} key={value} onClick={() => setTab(value)}>{label}</button>)}
        </div>
        {tab === "details" && (data ? <Details preview={data} /> : <p className="inspector-section subtle-copy">{loading ? "Loading details…" : "Details are unavailable."}</p>)}
        {tab === "versions" && <VersionPanel item={item} actorId={actorId} initialUpload={initial === "upload-version"} selected={selected}
          pick={(version) => setSelected(version.current ? null : version.id)} download={(id) => void download(id)} changed={changed} revision={revision} viewUploads={close} />}
        {tab === "activity" && <ItemActivity itemId={item.id} revision={revision} />}
      </aside>
    </div>
  </Modal>;
}
