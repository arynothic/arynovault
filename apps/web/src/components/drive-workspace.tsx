"use client";

import type { Breadcrumb, CursorPage, DriveItem } from "@cloudvault/shared";
import { Check, ChevronRight, HardDrive, Plus, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { defaultQuery, driveHref, locations, type BrowserQuery } from "../lib/drive-query";
import { browserApi, RequestError } from "../lib/http";
import { BrowserToolbar, FileBrowser, QuickAccess } from "./file-browser";
import type { ItemAction } from "./item-actions";
import { ItemDialog, type ItemDialogState, type ItemForm } from "./item-dialog";

type Notice = { message: string; error?: boolean; undo?: DriveItem };

export function DriveWorkspace({ query, page, folder, breadcrumbs, recent }: {
  query: BrowserQuery;
  page: CursorPage<DriveItem>;
  folder: DriveItem | null;
  breadcrumbs: Breadcrumb[];
  recent: DriveItem[];
}) {
  const router = useRouter();
  const [dialog, setDialog] = useState<ItemDialogState | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const selection = new Set(selected.filter((id) => page.items.some((item) => item.id === id)));
  const writable = query.view === "folder" && !query.q && folder?.permission !== "viewer";
  const title = query.q ? "Search results" : (folder?.name ?? locations[query.view]);
  const target = (id: string) => `drive/items/${id}`;

  function open(next: ItemDialogState) {
    setDialogError("");
    setDialog(next);
  }

  async function save(work: () => Promise<Notice | undefined>, withinDialog = false) {
    if (busy) return;
    setBusy(true);
    setDialogError("");
    try {
      const result = await work();
      if (result) {
        setNotice(result);
        setDialog(null);
        router.refresh();
      }
    } catch (error) {
      if (error instanceof RequestError && error.status === 401) {
        window.location.replace("/sign-in");
        return;
      }
      const message = error instanceof RequestError ? error.message : "Unable to complete this action. Try again.";
      if (withinDialog) setDialogError(message);
      else setNotice({ message, error: true });
    } finally {
      setBusy(false);
    }
  }

  function restore(item: DriveItem) {
    return save(async () => {
      await browserApi(`${target(item.id)}/restore`, { method: "POST" });
      return { message: "Item restored." };
    });
  }

  function download(item: DriveItem, withinDialog = false) {
    void save(async () => {
      const result = await browserApi<{ url: string }>(`files/${item.id}/download`);
      const url = new URL(result.url);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Invalid download address.");
      const link = document.createElement("a");
      link.href = url.href;
      link.referrerPolicy = "no-referrer";
      document.body.append(link);
      link.click();
      link.remove();
      return undefined;
    }, withinDialog);
  }

  function run(action: ItemAction, item: DriveItem) {
    switch (action) {
      case "download": download(item); return;
      case "restore": void restore(item); return;
      case "star": void save(async () => {
        await browserApi(target(item.id), { method: "PATCH", body: { starred: !item.starred } });
        return { message: item.starred ? "Star removed." : "Item starred." };
      }); return;
      case "trash": void save(async () => {
        await browserApi(target(item.id), { method: "DELETE" });
        setSelected((ids) => ids.filter((id) => id !== item.id));
        return { message: "Moved to Trash.", undo: item };
      }); return;
      default: open({ kind: action, item });
    }
  }

  async function submit(form: ItemForm) {
    if (!dialog) return;
    await save(async () => {
      switch (dialog.kind) {
        case "create":
          await browserApi("drive/folders", { method: "POST", body: { name: form.name, parentId: folder?.id ?? null } });
          return { message: "Folder created." };
        case "rename":
          await browserApi(target(dialog.item.id), { method: "PATCH", body: { name: form.name } });
          return { message: "Name updated." };
        case "move":
          await browserApi(target(dialog.item.id), { method: "PATCH", body: { parentId: form.parentId } });
          return { message: "Item moved." };
        case "copy":
          await browserApi(`${target(dialog.item.id)}/copy`, { method: "POST", body: form });
          return { message: "Folder copied." };
        case "purge":
          await browserApi(`${target(dialog.item.id)}/permanent`, { method: "DELETE" });
          return { message: "Item permanently deleted." };
        case "bulk-trash": {
          const results = await Promise.allSettled(dialog.items.map((item) => browserApi(target(item.id), { method: "DELETE" })));
          const rejected = dialog.items.filter((_, index) => results[index]?.status === "rejected");
          setSelected(rejected.map(({ id }) => id));
          if (rejected.length === dialog.items.length) throw new Error("Unable to move these items.");
          return rejected.length ? { message: "Some items could not be moved. Try again with the remaining selection.", error: true } : { message: "Items moved to Trash." };
        }
        case "details": return undefined;
      }
    }, true);
  }

  const selectedItems = page.items.filter(({ id }) => selection.has(id));
  return <div className="drive-workspace">
    {folder && <nav className="breadcrumbs" aria-label="Folder path">
      {folder.permission === "owner" && <Link href={driveHref(defaultQuery, { layout: query.layout })}><HardDrive size={16} aria-hidden="true" /> My Drive</Link>}
      {folder.permission !== "owner" && <Link href={driveHref(defaultQuery, { view: "shared", layout: query.layout })}>Shared with me</Link>}
      {breadcrumbs.map((crumb) => <span className="breadcrumb-part" key={crumb.id}>
        <ChevronRight size={14} aria-hidden="true" />
        {crumb.id === folder.id ? <span aria-current="page"><bdi>{crumb.name}</bdi></span> : <Link href={driveHref(defaultQuery, { folder: crumb.id, layout: query.layout })}><bdi>{crumb.name}</bdi></Link>}
      </span>)}
    </nav>}
    <header className="workspace-heading">
      <div><h1><bdi>{title}</bdi></h1>{query.q && <p>Showing matches for <strong>“<bdi>{query.q}</bdi>”</strong></p>}</div>
      {writable && <button className="button button-primary new-folder" type="button" onClick={() => open({ kind: "create" })}><Plus size={19} aria-hidden="true" /> New folder</button>}
    </header>

    <QuickAccess items={recent} query={query} open={(item) => open({ kind: "details", item })} />
    <section aria-labelledby="items-heading" className="browse-section">
      <BrowserToolbar query={query} count={page.items.length} />
      {selection.size > 0 && <div className="selection-bar">
        <strong>{selection.size} selected</strong>
        {query.view === "folder" && !query.q && selectedItems.every((item) => item.permission !== "viewer") && <button type="button" className="button" onClick={() => open({ kind: "bulk-trash", items: selectedItems })}>Move to Trash</button>}
        <button type="button" className="button" onClick={() => setSelected([])}>Clear selection</button>
      </div>}
      <FileBrowser query={query} page={page} selection={selection} disabled={busy} run={run}
        open={(item) => open({ kind: "details", item })}
        toggle={(id) => setSelected((ids) => ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id])}
        selectPage={() => setSelected(selection.size === page.items.length ? [] : page.items.map(({ id }) => id))} />
    </section>

    <div className={notice ? "toast" : "toast-region"}>
      <div role="status" className="toast-message">{notice && <>{notice.error ? <X size={18} aria-hidden="true" /> : <Check size={18} aria-hidden="true" />}{notice.message}</>}</div>
      {notice?.undo && <button type="button" className="button" disabled={busy} onClick={() => { if (notice.undo) void restore(notice.undo); }}>Undo</button>}
      {notice && <button className="icon-button" type="button" aria-label="Dismiss notification" onClick={() => setNotice(null)}><X size={17} aria-hidden="true" /></button>}
    </div>
    {dialog && <ItemDialog state={dialog} busy={busy} error={dialogError} close={() => setDialog(null)} submit={submit} download={(item) => download(item, true)} />}
  </div>;
}
