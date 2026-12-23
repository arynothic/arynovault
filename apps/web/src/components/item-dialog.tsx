"use client";

import type { DriveItem } from "@cloudvault/shared";
import { Download } from "lucide-react";
import { useState, type FormEvent } from "react";
import { exactBytes, formatBytes, formatDate } from "../lib/format";
import { Modal } from "./dialog";
import { describeFile, FileVisual, PermissionBadge } from "./file-visual";
import { FolderPicker } from "./folder-picker";

export type ItemDialogState = { kind: "create" } | { kind: "bulk-trash"; items: DriveItem[] }
  | { kind: "rename" | "move" | "copy" | "purge" | "details"; item: DriveItem };
export type ItemForm = { name: string; parentId: string | null };

const dialogTitles = {
  create: "Create folder", rename: "Rename item", move: "Move item", copy: "Copy folder", details: "Item details",
  purge: "Delete permanently", "bulk-trash": "Move to Trash",
};

export function ItemDialog({ state, close, submit, download, busy, error }: {
  state: ItemDialogState;
  close(): void;
  submit(form: ItemForm): Promise<void>;
  download(item: DriveItem): void;
  busy: boolean;
  error: string;
}) {
  const item = "item" in state ? state.item : null;
  const needsName = state.kind === "create" || state.kind === "rename" || state.kind === "copy";
  const needsDestination = state.kind === "move" || state.kind === "copy";
  const [destination, setDestination] = useState<{ id: string | null; writable: boolean } | null>(
    item?.permission === "owner" ? { id: null, writable: true } : null,
  );
  const [fieldError, setFieldError] = useState("");

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = event.currentTarget.elements.namedItem("name");
    const name = field instanceof HTMLInputElement ? field.value.trim() : "";
    if (needsName && !name) {
      setFieldError("Enter a name.");
      if (field instanceof HTMLInputElement) field.focus();
      return;
    }
    setFieldError("");
    if (!needsDestination || destination?.writable) void submit({ name, parentId: destination?.id ?? null });
  }

  return <Modal title={dialogTitles[state.kind]} close={close} busy={busy}>
    {state.kind === "details" && item ? <>
      <div className="detail-summary"><FileVisual item={item} large /><div><strong><bdi>{item.name}</bdi></strong><PermissionBadge item={item} /></div></div>
      <dl className="detail-data">
        <div><dt>Type</dt><dd>{describeFile(item)}</dd></div>
        {item.sizeBytes !== null && <div><dt>Size</dt><dd title={exactBytes(item.sizeBytes)}>{formatBytes(item.sizeBytes)}</dd></div>}
        <div><dt>Modified</dt><dd>{formatDate(item.updatedAt)}</dd></div>
        <div><dt>Created</dt><dd>{formatDate(item.createdAt)}</dd></div>
        {item.trashedAt && <div><dt>Moved to Trash</dt><dd>{formatDate(item.trashedAt)}</dd></div>}
      </dl>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="button" data-dialog-focus disabled={busy} onClick={close}>Close</button>
        {item.kind === "file" && !item.trashedAt && <button type="button" className="button button-primary" disabled={busy} onClick={() => download(item)}>
          <Download size={16} aria-hidden="true" /> {busy ? "Preparing…" : "Download"}
        </button>}
      </div>
    </> : <form onSubmit={send} noValidate>
      {state.kind === "purge" && <p className="dialog-copy">Permanently delete <strong><bdi>{item?.name}</bdi></strong> and its versions? This action cannot be undone.</p>}
      {state.kind === "bulk-trash" && <p className="dialog-copy">Move the {state.items.length} selected items to Trash? You can restore them from Trash.</p>}
      {needsName && <div className="field">
        <label htmlFor="item-name">{state.kind === "create" ? "Folder name" : "Name"}</label>
        <input id="item-name" name="name" data-dialog-focus defaultValue={state.kind === "rename" ? item?.name : state.kind === "copy" ? `${item?.name ?? "Folder"} copy` : ""}
          placeholder={state.kind === "create" ? "Project notes" : undefined} maxLength={255} required aria-invalid={Boolean(fieldError)}
          aria-describedby={fieldError ? "item-name-error" : undefined} />
        {fieldError && <p id="item-name-error" className="field-error">{fieldError}</p>}
      </div>}
      {needsDestination && item && <FolderPicker item={item} select={setDestination} />}
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="button" data-dialog-focus={!needsName ? true : undefined} onClick={close} disabled={busy}>Cancel</button>
        <button type="submit" className={`button ${state.kind === "purge" ? "button-danger" : "button-primary"}`}
          disabled={busy || (needsDestination && (!destination?.writable || (state.kind === "move" && destination.id === item?.parentId)))}>
          {busy ? "Saving…" : state.kind === "rename" ? "Save name" : dialogTitles[state.kind]}
        </button>
      </div>
    </form>}
  </Modal>;
}
