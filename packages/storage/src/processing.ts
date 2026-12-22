import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import type { createStorageClients } from "./index";

export function createProcessingStorage({ client, bucket }: ReturnType<typeof createStorageClients>) {
  return {
    async stream(key: string, etag: string, signal: AbortSignal, maxBytes?: number): Promise<AsyncIterable<Uint8Array>> {
      const response = await client.send(new GetObjectCommand({
        Bucket: bucket, Key: key, IfMatch: etag,
        ...(maxBytes === undefined ? {} : { Range: `bytes=0-${maxBytes - 1}` }),
      }), { abortSignal: signal });
      if (!response.Body) throw new Error("Storage returned no version body.");
      return response.Body as AsyncIterable<Uint8Array>;
    },
    /** A lost write response is resolved by checking the version marker at the deterministic key. */
    async thumbnail(key: string, versionId: string, bytes: Uint8Array) {
      const signal = AbortSignal.timeout(30_000);
      try {
        await client.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: bytes, ContentType: "image/webp", IfNoneMatch: "*",
          Metadata: { "cloudvault-upload-id": versionId },
        }), { abortSignal: signal });
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "PreconditionFailed") throw error;
        const current = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal });
        if (current.Metadata?.["cloudvault-upload-id"] !== versionId) throw error;
      }
    },
  };
}

export type ProcessingStorage = ReturnType<typeof createProcessingStorage>;
