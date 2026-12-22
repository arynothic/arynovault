import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand,
  DeleteObjectCommand, HeadObjectCommand, ListMultipartUploadsCommand, ListPartsCommand,
  PutObjectCommand, S3ServiceException, UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { createStorageClients } from "./index";

export interface StoragePart {
  partNumber: number;
  etag: string;
  size: number;
}

export interface StorageObject {
  uploadId: string | undefined;
  etag: string | undefined;
  size: number | undefined;
  providerVersionId: string | undefined;
}

const metadataKey = "cloudvault-upload-id";
const timeout = () => ({ abortSignal: AbortSignal.timeout(10_000) });

function missing(error: unknown, name: string) {
  return error instanceof S3ServiceException && (error.name === name || error.$metadata.httpStatusCode === 404);
}

export function createMultipartStorage({ client, presigningClient, bucket }: ReturnType<typeof createStorageClients>) {
  const at = (key: string) => ({ Bucket: bucket, Key: key });

  async function listParts(key: string, uploadId: string): Promise<StoragePart[] | null> {
    const parts: StoragePart[] = [];
    let marker: string | undefined;
    try {
      do {
        const page = await client.send(new ListPartsCommand({
          ...at(key), UploadId: uploadId, PartNumberMarker: marker,
        }), timeout());
        for (const part of page.Parts ?? []) {
          if (part.PartNumber === undefined || part.Size === undefined || part.ETag === undefined) {
            throw new Error("Storage returned an incomplete part record.");
          }
          parts.push({ partNumber: part.PartNumber, size: part.Size, etag: part.ETag });
        }
        const next = page.IsTruncated ? page.NextPartNumberMarker : undefined;
        if (page.IsTruncated && (!next || next === marker)) throw new Error("Invalid S3 part page marker.");
        marker = next;
      } while (marker !== undefined);
    } catch (error) {
      if (missing(error, "NoSuchUpload")) return null;
      throw error;
    }
    return parts;
  }

  return {
    /** The immutable key lets a retry adopt an upload whose creation response was lost. */
    async findMultipart(key: string): Promise<string[]> {
      const sessions: string[] = [];
      let keyMarker: string | undefined;
      let uploadIdMarker: string | undefined;
      do {
        const page = await client.send(new ListMultipartUploadsCommand({
          Bucket: bucket, Prefix: key, KeyMarker: keyMarker, UploadIdMarker: uploadIdMarker,
        }), timeout());
        for (const upload of page.Uploads ?? []) {
          if (upload.Key === key && upload.UploadId) sessions.push(upload.UploadId);
        }
        const nextKey = page.IsTruncated ? page.NextKeyMarker : undefined;
        const nextUpload = page.IsTruncated ? page.NextUploadIdMarker : undefined;
        if (page.IsTruncated && (!nextKey || (nextKey === keyMarker && nextUpload === uploadIdMarker))) {
          throw new Error("Invalid S3 upload page marker.");
        }
        keyMarker = nextKey;
        uploadIdMarker = nextUpload;
      } while (keyMarker !== undefined);
      return sessions;
    },
    async create(key: string, sessionId: string): Promise<string> {
      const result = await client.send(new CreateMultipartUploadCommand({
        ...at(key), ContentType: "application/octet-stream", Metadata: { [metadataKey]: sessionId },
      }), timeout());
      if (!result.UploadId) throw new Error("Storage did not return a multipart ID.");
      return result.UploadId;
    },
    presign(key: string, uploadId: string, part: number, size: number, expiresIn: number): Promise<string> {
      return getSignedUrl(presigningClient, new UploadPartCommand({
        ...at(key), UploadId: uploadId, PartNumber: part, ContentLength: size,
      }), { expiresIn, signableHeaders: new Set(["content-length"]) });
    },
    listParts,
    async complete(key: string, uploadId: string, parts: StoragePart[]): Promise<void> {
      await client.send(new CompleteMultipartUploadCommand({
        ...at(key), UploadId: uploadId, IfNoneMatch: "*",
        MultipartUpload: { Parts: parts.map(({ partNumber, etag }) => ({ PartNumber: partNumber, ETag: etag })) },
      }), { abortSignal: AbortSignal.timeout(75_000) });
    },
    async putEmpty(key: string, sessionId: string): Promise<void> {
      await client.send(new PutObjectCommand({
        ...at(key), Body: new Uint8Array(), ContentLength: 0, ContentType: "application/octet-stream",
        IfNoneMatch: "*", Metadata: { [metadataKey]: sessionId },
      }), timeout());
    },
    async head(key: string): Promise<StorageObject | null> {
      try {
        const result = await client.send(new HeadObjectCommand(at(key)), timeout());
        return {
          uploadId: result.Metadata?.[metadataKey], size: result.ContentLength, etag: result.ETag,
          providerVersionId: result.VersionId,
        };
      } catch (error) {
        if (missing(error, "NotFound")) return null;
        throw error;
      }
    },
    async abort(key: string, uploadId: string): Promise<void> {
      try {
        await client.send(new AbortMultipartUploadCommand({ ...at(key), UploadId: uploadId }), timeout());
      } catch (error) {
        if (!missing(error, "NoSuchUpload")) throw error;
      }
      if ((await listParts(key, uploadId))?.length) throw new Error("Storage still has multipart parts.");
    },
    async deleteUnpublished(key: string, providerVersionId: string | undefined): Promise<void> {
      await client.send(new DeleteObjectCommand({ ...at(key), VersionId: providerVersionId }), timeout());
    },
  };
}

export type MultipartStorage = ReturnType<typeof createMultipartStorage>;
