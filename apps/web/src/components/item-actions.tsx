"use client";

import type { DriveItem } from "@cloudvault/shared";
import { Copy, Download, Ellipsis, Eye, FolderInput, History, Info, Pencil, RotateCcw, Share2, Star, Trash2, Upload } from "lucide-react";
import { Popover } from "./popover";

export type ItemAction = "details" | "preview" | "versions" | "upload-version" | "share" | "download" | "star" | "rename" | "move" | "copy" | "trash" | "restore" | "purge";

export function ItemActions({ item, disabled, run }: { item: DriveItem; disabled: boolean; run(action: ItemAction, item: DriveItem): void }) {
  const editing = item.permission !== "viewer";
  const allowed = item.trashedAt ? [
    { do: "details", label: "Details", icon: Info, show: true },
    { do: "restore", label: "Restore", icon: RotateCcw, show: editing },
    { do: "purge", label: "Delete permanently", icon: Trash2, show: item.permission === "owner" },
  ] as const : [
    { do: "preview", label: "Preview", icon: Eye, show: item.kind === "file" },
    { do: "details", label: "Details", icon: Info, show: true },
    { do: "download", label: "Download", icon: Download, show: item.kind === "file" },
    { do: "versions", label: "Version history", icon: History, show: item.kind === "file" },
    { do: "upload-version", label: "Upload new version", icon: Upload, show: editing && item.kind === "file" },
    { do: "share", label: "Share", icon: Share2, show: item.permission === "owner" },
    { do: "star", label: item.starred ? "Remove star" : "Add star", icon: Star, show: true },
    { do: "rename", label: "Rename", icon: Pencil, show: editing },
    { do: "move", label: "Move", icon: FolderInput, show: editing && (item.permission === "owner" || item.parentId !== null) },
    { do: "copy", label: "Copy folder", icon: Copy, show: editing && item.kind === "folder" },
    { do: "trash", label: "Move to Trash", icon: Trash2, show: editing },
  ] as const;

  return <Popover label={`Actions for ${item.name}`} className="icon-button item-menu" controls={(close) => allowed.map((action) => {
    if (!action.show) return null;
    const Glyph = action.icon;
    return <button key={action.do} type="button" disabled={disabled}
      className={`menu-option${action.do === "purge" || action.do === "trash" ? " menu-danger" : ""}`} onClick={() => {
        close();
        run(action.do, item);
      }}><Glyph size={17} aria-hidden="true" /> {action.label}</button>;
  })}><Ellipsis size={20} aria-hidden="true" /></Popover>;
}
