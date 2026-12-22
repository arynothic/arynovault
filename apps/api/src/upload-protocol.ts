import { UploadError } from "@cloudvault/db";
import { maxUploadObjectBytes, maxUploadParts } from "@cloudvault/shared";

const mebibyte = 1024 ** 2;

export function multipartPlan(size: number) {
  if (!Number.isSafeInteger(size) || size < 0 || size > maxUploadObjectBytes) {
    throw new UploadError("UPLOAD_TOO_LARGE", "This file exceeds the supported upload size.");
  }
  const chunkSize = Math.max(8, Math.ceil(size / maxUploadParts / mebibyte)) * mebibyte;
  return { chunkSize, partCount: Math.ceil(size / chunkSize) };
}

const generic = "application/octet-stream";
const typesByExtension = new Map<string, string>([
  ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["png", "image/png"], ["gif", "image/gif"],
  ["webp", "image/webp"], ["svg", "image/svg+xml"], ["avif", "image/avif"],
  ["pdf", "application/pdf"], ["json", "application/json"], ["txt", "text/plain"], ["md", "text/markdown"],
  ["csv", "text/csv"], ["html", "text/html"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ["zip", "application/zip"], ["gz", "application/gzip"], ["tar", "application/x-tar"],
  ["7z", "application/x-7z-compressed"], ["rar", "application/vnd.rar"],
  ["mp3", "audio/mpeg"], ["wav", "audio/wav"], ["ogg", "audio/ogg"], ["m4a", "audio/mp4"],
  ["mp4", "video/mp4"], ["webm", "video/webm"], ["mov", "video/quicktime"],
]);
const mimeAliases = new Map([
  ["image/jpg", "image/jpeg"], ["application/x-zip-compressed", "application/zip"],
  ["application/x-gzip", "application/gzip"], ["application/x-rar-compressed", "application/vnd.rar"],
  ["audio/x-wav", "audio/wav"], ["audio/x-m4a", "audio/mp4"], ["text/x-markdown", "text/markdown"],
]);

/** Validate declared metadata. Object storage still receives an inert content type until an authorized read. */
export function uploadMimeType(name: string, declaredType: string): string {
  const dot = name.lastIndexOf(".");
  const guessed = dot > 0 ? typesByExtension.get(name.slice(dot + 1).toLowerCase()) : undefined;
  const type = mimeAliases.get(declaredType) ?? declaredType;
  if (type === generic) return guessed ?? generic;
  if (guessed === type || (type === "text/plain" && guessed?.startsWith("text/"))) return guessed;
  if (guessed === undefined) return type === "text/plain" ? type : generic;
  throw new UploadError("UPLOAD_TYPE_MISMATCH", "The filename extension and declared file type do not match.");
}
