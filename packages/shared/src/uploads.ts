import { z } from "zod";
import { driveNameSchema, itemIdSchema } from "./drive";

export const maxUploadObjectBytes = 5 * 1024 ** 4;
export const minUploadPartBytes = 5 * 1024 ** 2;
export const maxUploadPartBytes = 5 * 1024 ** 3;
export const maxUploadParts = 10_000;

export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/i).toLowerCase();
export const eTagSchema = z.string().max(130).regex(/^(?:"[\x21\x23-\x7e]{1,128}"|[\x21\x23-\x7e]{1,128})$/)
  .transform((etag) => etag.startsWith('"') ? etag : `"${etag}"`);

export const uploadInitSchema = z.strictObject({
  requestId: itemIdSchema,
  name: driveNameSchema,
  size: z.int().min(0).max(maxUploadObjectBytes),
  mimeType: z.string().trim().toLowerCase().max(127).regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/)
    .default("application/octet-stream"),
  parentId: itemIdSchema.nullable().default(null),
  fileId: itemIdSchema.optional(),
  sha256: sha256Schema.optional(),
  changeNote: z.string().trim().min(1).max(500).refine((note) => !/\p{Cc}/u.test(note)).optional(),
}).refine(({ fileId, parentId }) => fileId === undefined || parentId === null, "Choose a file or a parent folder.");

export const uploadPartSchema = z.strictObject({
  etag: eTagSchema,
  size: z.int().min(1).max(maxUploadPartBytes),
  sha256: sha256Schema.optional(),
});

export type UploadInitInput = z.infer<typeof uploadInitSchema>;
export type UploadPartInput = z.infer<typeof uploadPartSchema>;
export type UploadState = "initializing" | "active" | "completing" | "completed" | "aborting" | "aborted";

export interface UploadedPart {
  partNumber: number;
  etag: string;
  size: number;
}

export interface UploadResult {
  fileId: string;
  versionId: string;
  versionNumber: number;
}

export interface UploadStatus {
  id: string;
  state: UploadState;
  expectedSize: number;
  chunkSize: number;
  partCount: number;
  expiresAt: string;
  parts: UploadedPart[];
  uploadedBytes: number;
  result: UploadResult | null;
}
