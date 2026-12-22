import type { PreviewKind } from "@cloudvault/shared";

const rasterTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);
const textTypes = new Set(["application/json", "application/xml", "application/javascript", "application/typescript"]);

export function previewKind(mime: string): PreviewKind {
  if (rasterTypes.has(mime)) return "image";
  if (mime === "application/pdf") return "pdf";
  if (mime.startsWith("text/") || textTypes.has(mime)) return "text";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  return "unsupported";
}

export function contentDisposition(mode: "inline" | "attachment", name: string): string {
  const normalized = new TextDecoder().decode(new TextEncoder().encode(name));
  const sanitized = normalized.replace(/[\p{Cc}\p{Cf}/\\]/gu, "_").trim();
  const safeName = !sanitized || sanitized === "." || sanitized === ".." ? "file" : sanitized;
  const ascii = safeName.replace(/[^ -~]|["%]/g, "_");
  const utf8 = encodeURIComponent(safeName).replace(/['()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${mode}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}
