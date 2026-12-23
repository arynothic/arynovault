import type { ObjectAccess } from "@cloudvault/shared";

export function safeObjectUrl(value: string, external = false): string {
  const url = new URL(value);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || (external && url.origin === window.location.origin)) {
    throw new Error("This storage address is unavailable. Try again.");
  }
  return url.href;
}

export function openDownload(access: Pick<ObjectAccess, "url">) {
  const link = document.createElement("a");
  link.href = safeObjectUrl(access.url);
  link.rel = "noreferrer";
  link.referrerPolicy = "no-referrer";
  document.body.append(link);
  link.click();
  link.remove();
}

export async function readPreviewText(response: Response, limit = 256 * 1024): Promise<{ text: string; clipped: boolean }> {
  if (!response.ok) throw new Error("Unable to read this preview. Refresh the preview and try again.");
  const reader = response.body?.getReader();
  if (!reader) return { text: "", clipped: false };
  const decoder = new TextDecoder();
  const fragments: string[] = [];
  let remaining = limit;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return { text: fragments.join("") + decoder.decode(), clipped: false };
      fragments.push(decoder.decode(chunk.value.subarray(0, remaining), { stream: true }));
      if (chunk.value.byteLength > remaining) {
        return { text: fragments.join("") + decoder.decode(), clipped: true };
      }
      remaining -= chunk.value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
