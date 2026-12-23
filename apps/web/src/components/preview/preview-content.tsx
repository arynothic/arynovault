"use client";

import type { ObjectAccess, PreviewKind } from "@cloudvault/shared";
import { ArrowUpRight, Download, FileText } from "lucide-react";
import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { formatBytes } from "../../lib/format";
import { safeObjectUrl } from "../../lib/object-access";

const TextPreview = dynamic(() => import("./text-preview"), { ssr: false, loading: () => <p className="preview-fallback">Loading text preview…</p> });

export interface PreviewAsset {
  name: string;
  kind: PreviewKind;
  access: ObjectAccess | null;
  mimeType: string;
  sizeBytes: string;
  truncated: boolean;
  thumbnail?: ObjectAccess | null;
}

export function PreviewContent({ asset, refresh, download }: { asset: PreviewAsset; refresh(): void; download?: () => void }) {
  const [failedUrl, setFailedUrl] = useState("");
  const [loaded, setLoaded] = useState("");
  const [failedThumbnail, setFailedThumbnail] = useState("");
  const position = useRef(0);
  const access = asset.access;
  if (!access || asset.kind === "unsupported") return <div className="preview-fallback">
    <div className="empty-icon"><FileText size={26} aria-hidden="true" /></div><h3>Preview unavailable</h3>
    <p><bdi>{asset.mimeType}</bdi> · {formatBytes(asset.sizeBytes)}</p>
    {download && <button className="button button-primary" onClick={download}><Download size={16} aria-hidden="true" /> Download file</button>}
  </div>;

  let url: string;
  try { url = safeObjectUrl(access.url, true); } catch {
    return <div className="preview-fallback" role="status"><p>This storage address cannot be previewed.</p>{download && <button className="button" onClick={download}>Download file</button>}</div>;
  }
  if (url === failedUrl) return <div className="preview-fallback" role="status"><p>Unable to load the preview. Its storage link may have expired.</p>
    <button className="button" onClick={() => { setFailedUrl(""); refresh(); }}>Refresh preview</button></div>;

  switch (asset.kind) {
    case "text": return <TextPreview access={access} name={asset.name} truncated={asset.truncated} retry={refresh} />;
    case "image": {
      let thumbnail: string | undefined;
      try { if (asset.thumbnail) thumbnail = safeObjectUrl(asset.thumbnail.url, true); } catch { /* Full-size preview remains available. */ }
      const thumbnailSrc = loaded !== url && failedThumbnail !== thumbnail ? thumbnail : undefined;
      return <div className="image-preview">
        {thumbnailSrc && <img className="thumbnail-preview" src={thumbnailSrc} alt="" referrerPolicy="no-referrer" onError={() => setFailedThumbnail(thumbnailSrc)} />}
        <img src={url} referrerPolicy="no-referrer" alt={asset.name} onLoad={() => setLoaded(url)} onError={() => setFailedUrl(url)} />
      </div>;
    }
    case "pdf": return <div className="pdf-preview">
      <div className="preview-links"><button className="button" onClick={refresh}>Refresh PDF</button>
        <a className="text-action" href={url} target="_blank" rel="noreferrer">Open PDF in a new tab <ArrowUpRight size={15} aria-hidden="true" /></a></div>
      <iframe title={`PDF preview for ${asset.name}`} src={url} referrerPolicy="no-referrer" />
    </div>;
    case "audio":
    case "video": {
      const Media = asset.kind;
      return <div className="media-preview" data-media={asset.kind}>
        <Media controls preload="metadata" src={url} aria-label={asset.name}
          onLoadedMetadata={(event) => { if (position.current > 0) event.currentTarget.currentTime = position.current; }}
          onTimeUpdate={(event) => { position.current = event.currentTarget.currentTime; }}
          onError={() => setFailedUrl(url)} />
      </div>;
    }
  }
}
