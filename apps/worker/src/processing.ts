import { createHash } from "node:crypto";
import { completeMetadata, completeThumbnail, failProcessing, processingVersion, withVersionLease,
  type Database, type ExtractedMetadata, type ProcessingVersion } from "@cloudvault/db";
import { UnrecoverableError, type EnqueueProcessing, type FileJob } from "@cloudvault/jobs";
import { itemIdSchema } from "@cloudvault/shared";
import { thumbnailObjectKey, type ProcessingStorage } from "@cloudvault/storage";
import sharp from "sharp";

const sampleBytes = 512;
const maxImageBytes = 12 * 1024 * 1024;
const maxImagePixels = 16_000_000;
const rasterTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
sharp.cache(false);
sharp.concurrency(1);

function startsWith(bytes: Buffer, signature: number[]) {
  return signature.every((byte, index) => bytes[index] === byte);
}

function rasterType(bytes: Buffer): string | undefined {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))) return "image/gif";
  return undefined;
}

function inspectPrefix(bytes: Buffer): ExtractedMetadata {
  const imageType = rasterType(bytes);
  if (imageType) return { detectedMimeType: imageType };
  const content = bytes.toString("ascii", 0, 44);
  const pdf = /^%PDF-(\d\.\d)\b/.exec(content);
  if (pdf?.[1]) return { container: "pdf", formatVersion: pdf[1] };
  if (content.startsWith("RIFF") && content.slice(8, 16) === "WAVEfmt " && bytes.length >= 28) {
    return { container: "wav", channels: bytes.readUInt16LE(22), sampleRate: bytes.readUInt32LE(24) };
  }
  if (content.slice(4, 8) === "ftyp") return { container: "iso-base-media" };
  if (content.startsWith("OggS")) return { container: "ogg" };
  if (content.startsWith("ID3")) return { container: "mp3" };
  return {};
}

/** Consume one streamed chunk at a time and retain only a small prefix for format inspection. */
export async function measureObject(stream: AsyncIterable<Uint8Array>, expectedBytes: bigint) {
  const hash = createHash("sha256");
  const prefix = Buffer.alloc(sampleBytes);
  let copied = 0;
  let count = 0n;
  for await (const chunk of stream) {
    count += BigInt(chunk.byteLength);
    if (count > expectedBytes) throw new UnrecoverableError("Version byte count exceeds the published size.");
    hash.update(chunk);
    if (copied < prefix.length) {
      const length = Math.min(chunk.byteLength, prefix.length - copied);
      prefix.set(chunk.subarray(0, length), copied);
      copied += length;
    }
  }
  if (count !== expectedBytes) throw new Error("Version stream ended before the published size.");
  return { digest: hash.digest("hex"), metadata: inspectPrefix(prefix.subarray(0, copied)) };
}

async function imageDerivative(storage: ProcessingStorage, version: ProcessingVersion) {
  if (!rasterTypes.has(version.mimeType) || version.bytes < 1n || version.bytes > BigInt(maxImageBytes)) return null;
  const bytes = Buffer.alloc(Number(version.bytes));
  const stream = await storage.stream(version.key, version.etag, AbortSignal.timeout(60_000), bytes.length);
  let offset = 0;
  for await (const chunk of stream) {
    if (offset + chunk.byteLength > bytes.length) throw new Error("Image read exceeds its size limit.");
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (offset !== bytes.length) throw new Error("Image read is incomplete.");
  if (!rasterType(bytes)) return null;

  try {
    const image = sharp(bytes, { limitInputPixels: maxImagePixels, pages: 1, failOn: "error" });
    const info = await image.metadata();
    if (!info.width || !info.height || info.width * info.height > maxImagePixels) return null;
    const thumbnail = await image.autoOrient().resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 78 }).timeout({ seconds: 10 }).toBuffer();
    return { thumbnail, metadata: { width: info.autoOrient.width, height: info.autoOrient.height, format: info.format } };
  } catch {
    // Original bytes remain readable when a verified file has no supported thumbnail.
    return null;
  }
}

export function createFileProcessor(database: Database, storage: ProcessingStorage, enqueue: EnqueueProcessing) {
  return async ({ data, name, attemptsMade, opts }: Pick<FileJob, "data" | "name" | "attemptsMade" | "opts">) => {
    const id = itemIdSchema.safeParse(data?.versionId);
    if (!id.success) throw new UnrecoverableError("Expected a version UUID.");

    return withVersionLease(database, id.data, async (sql) => {
      const version = await processingVersion(sql, id.data);
      if (!version || version.status !== "pending") return "skipped";
      try {
        if (name === "metadata-extraction") {
          if (version.sha256 === null) {
            const signal = AbortSignal.timeout(30 * 60_000);
            const result = await measureObject(await storage.stream(version.key, version.etag, signal), version.bytes);
            const valid = version.expectedSha256 === null || result.digest === version.expectedSha256;
            const image = valid && version.bytes <= BigInt(maxImageBytes) && rasterTypes.has(version.mimeType)
              && result.metadata.detectedMimeType !== undefined;
            const status = valid ? (image ? "pending" : "ready") : "failed";
            const updated = await completeMetadata(sql, version.id, result.digest, result.metadata, status);
            if (!updated || status === "ready") return status;
            if (!valid) throw new UnrecoverableError("Version checksum does not match the upload claim.");
          }
          await enqueue("thumbnail-generation", version.id, version.sha256 !== null);
          return "queued";
        }
        if (name !== "thumbnail-generation") throw new UnrecoverableError("Unknown file processing job.");
        if (version.sha256 === null) throw new Error("Integrity verification is still pending.");
        const image = await imageDerivative(storage, version);
        const key = image ? thumbnailObjectKey(version.ownerId, version.id) : null;
        if (image && key) await storage.thumbnail(key, version.id, image.thumbnail);
        await completeThumbnail(sql, version.id, key, image?.metadata ?? {});
        return image ? "generated" : "unsupported";
      } catch (error) {
        if (error instanceof UnrecoverableError || attemptsMade + 1 >= (opts.attempts ?? 1)) await failProcessing(sql, version.id);
        throw error;
      }
    });
  };
}
