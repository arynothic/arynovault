import type { DriveItem } from "@cloudvault/shared";
import { AudioLines, File, FileArchive, FileText, Folder, Image, Video } from "lucide-react";

const glyphs = { folder: Folder, document: FileText, image: Image, video: Video, audio: AudioLines, archive: FileArchive, other: File };
const singular = { folder: "Folder", document: "Document", image: "Image", video: "Video", audio: "Audio", archive: "Archive", other: "File" };

export function describeFile(item: DriveItem) {
  const extension = /\.([a-z0-9]{1,7})$/iu.exec(item.name)?.[1];
  return item.kind === "file" && extension ? extension.toUpperCase() : singular[item.type];
}

export function FileVisual({ item, large = false }: { item: DriveItem; large?: boolean }) {
  const Glyph = glyphs[item.type];
  return <span className={`file-glyph${large ? " file-glyph-large" : ""}`} data-kind={item.type} aria-hidden="true">
    <Glyph size={large ? 27 : 20} strokeWidth={1.7} />
  </span>;
}

export function PermissionBadge({ item }: { item: DriveItem }) {
  return item.permission === "owner" ? null : <span className="permission-badge">{item.permission === "viewer" ? "Viewer" : "Editor"}</span>;
}
