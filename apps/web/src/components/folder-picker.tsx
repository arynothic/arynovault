"use client";

import type { CursorPage, DriveItem } from "@cloudvault/shared";
import { ArrowLeft, ChevronRight, Folder } from "lucide-react";
import { useEffect, useState } from "react";
import { browserApi } from "../lib/http";

type Selection = { id: string | null; name: string; writable: boolean };

export function FolderPicker({ item, select }: { item: DriveItem; select(target: Selection | null): void }) {
  const [path, setPath] = useState<Selection[]>([{ id: null, name: item.permission === "owner" ? "My Drive" : "Shared with me", writable: item.permission === "owner" }]);
  const current = path.at(-1);
  const [page, setPage] = useState<CursorPage<DriveItem> | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [morePending, setMorePending] = useState(false);
  const params = new URLSearchParams({ limit: "32", type: "folder", view: !current?.id && item.permission !== "owner" ? "shared" : "folder" });
  if (current?.id) params.set("parentId", current.id);
  const search = params.toString();

  useEffect(() => {
    let active = true;
    setPage(null);
    setMorePending(false);
    setError("");
    void browserApi<CursorPage<DriveItem>>(`drive/items?${search}`).then((result) => {
      if (active) setPage(result);
    }, () => {
      if (active) setError("Unable to open this destination. Try again.");
    });
    return () => { active = false; };
  }, [search, reload]);

  const choices = page?.items.filter((folder) => folder.id !== item.id && folder.ownerId === item.ownerId) ?? [];
  return <div className="folder-picker">
    <div className="folder-picker-current">
      {path.length > 1 && <button type="button" className="icon-button" aria-label="Open parent folder" disabled={morePending} onClick={() => {
        const next = path.slice(0, -1);
        setPath(next);
        select(next.at(-1) ?? null);
      }}><ArrowLeft size={17} aria-hidden="true" /></button>}
      <strong><bdi>{current?.name}</bdi></strong>
    </div>
    <div className="folder-picker-items" aria-busy={!page && !error}>
      {error && <div className="picker-notice" role="status"><p>{error}</p><button type="button" className="button" onClick={() => setReload(reload + 1)}>Try again</button></div>}
      {!page && !error && <p className="picker-notice" role="status">Loading folders…</p>}
      {page && !choices.length && <p className="picker-notice">No subfolders on this page.</p>}
      {choices.map((folder) => <button key={folder.id} className="menu-option" type="button" disabled={morePending} onClick={() => {
        const next = { id: folder.id, name: folder.name, writable: folder.permission !== "viewer" };
        setPath([...path, next]);
        select(next);
      }}>
        <Folder size={18} aria-hidden="true" /><bdi>{folder.name}</bdi><ChevronRight className="row-chevron" size={16} aria-hidden="true" />
      </button>)}
      {page?.nextCursor && <button type="button" className="button picker-more" disabled={morePending} onClick={async () => {
        setMorePending(true);
        setError("");
        try {
          const next = await browserApi<CursorPage<DriveItem>>(`drive/items?${search}&cursor=${encodeURIComponent(page.nextCursor ?? "")}`);
          setPage({ items: [...page.items, ...next.items], nextCursor: next.nextCursor });
        } catch {
          setError("Unable to load more folders. Try again.");
        } finally {
          setMorePending(false);
        }
      }}>{morePending ? "Loading…" : "Load more folders"}</button>}
    </div>
    {current && !current.writable && <p className="picker-notice">Choose a folder you can edit.</p>}
  </div>;
}
