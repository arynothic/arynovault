import { CopyObjectCommand, GetObjectCommand, UploadPartCopyCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { createStorageClients } from "./index";
import type { StoragePart } from "./multipart";

export interface ReadObjectOptions {
  key: string;
  contentType: string;
  disposition: string;
  expiresIn: number;
  range?: string;
  signingDate?: Date;
}

export interface CopyVersionSource {
  key: string;
  etag: string;
}

function sourcePath(bucket: string, key: string) {
  return [bucket, ...key.split("/")].map(encodeURIComponent).join("/");
}

export function createVersionStorage({ client, presigningClient, bucket }: ReturnType<typeof createStorageClients>) {
  return {
    signRead({ key, contentType, disposition, expiresIn, range, signingDate }: ReadObjectOptions) {
      return getSignedUrl(presigningClient, new GetObjectCommand({
        Bucket: bucket, Key: key, Range: range, ResponseContentType: contentType,
        ResponseContentDisposition: disposition, ResponseCacheControl: "private, no-store",
      }), {
        expiresIn,
        ...(range === undefined ? {} : { signableHeaders: new Set(["range"]) }),
        ...(signingDate === undefined ? {} : { signingDate }),
      });
    },
    async copy(source: CopyVersionSource, key: string, versionId: string): Promise<void> {
      await client.send(new CopyObjectCommand({
        Bucket: bucket, Key: key, CopySource: sourcePath(bucket, source.key), CopySourceIfMatch: source.etag,
        IfNoneMatch: "*", MetadataDirective: "REPLACE", ContentType: "application/octet-stream",
        Metadata: { "cloudvault-upload-id": versionId },
      }), { abortSignal: AbortSignal.timeout(75_000) });
    },
    async copyPart(source: CopyVersionSource, key: string, uploadId: string, partNumber: number, offset: number, size: number): Promise<StoragePart> {
      const result = await client.send(new UploadPartCopyCommand({
        Bucket: bucket, Key: key, UploadId: uploadId, PartNumber: partNumber,
        CopySource: sourcePath(bucket, source.key), CopySourceIfMatch: source.etag,
        CopySourceRange: `bytes=${offset}-${offset + size - 1}`,
      }), { abortSignal: AbortSignal.timeout(30_000) });
      const etag = result.CopyPartResult?.ETag;
      if (!etag) throw new Error("Storage did not return a copied part ETag.");
      return { partNumber, etag, size };
    },
  };
}

export type VersionStorage = ReturnType<typeof createVersionStorage>;
