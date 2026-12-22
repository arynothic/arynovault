import { z } from "zod";
import { drivePageSchema, itemIdSchema } from "./drive";
import type { UploadResult } from "./uploads";

export const singleCopyMaxBytes = 5_000_000_000;
export const textPreviewMaxBytes = 256 * 1024;

export const versionQuerySchema = z.strictObject({ versionId: itemIdSchema.optional() });
export const versionListSchema = drivePageSchema.omit({ cursor: true }).extend({
  before: z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.int().max(2147483647)).optional(),
});
export const restoreVersionSchema = z.strictObject({ requestId: itemIdSchema });

export type VersionListQuery = z.infer<typeof versionListSchema>;
export type VersionProcessingState = "pending" | "ready" | "failed";

export interface FileVersion {
  id: string;
  fileId: string;
  versionNumber: number;
  current: boolean;
  sizeBytes: string;
  mimeType: string;
  etag: string;
  sha256: string | null;
  expectedSha256: string | null;
  uploaderId: string;
  changeNote: string | null;
  restoredFromVersionId: string | null;
  processingStatus: VersionProcessingState;
  processingError: "integrity_mismatch" | "processing_failed" | null;
  metadata: Record<string, string | number | boolean>;
  createdAt: string;
}

export interface VersionHistory {
  items: FileVersion[];
  nextBefore: number | null;
  currentVersionId: string | null;
  currentBytes: string;
  historyBytes: string;
}

export type PreviewKind = "image" | "pdf" | "text" | "audio" | "video" | "unsupported";
export interface ObjectAccess {
  url: string;
  expiresIn: number;
  headers: Record<string, string>;
}

export interface FilePreview {
  name: string;
  version: FileVersion;
  kind: PreviewKind;
  access: ObjectAccess | null;
  thumbnail: ObjectAccess | null;
  truncated: boolean;
}

export type RestoreResponse =
  | { state: "copying"; restoreId: string; completedParts: number; totalParts: number }
  | { state: "completed"; restoreId: string; result: UploadResult };
