import { S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";

export interface StorageConfig {
  bucket: string;
  region: string;
  forcePathStyle: boolean;
  endpoint?: string;
  publicEndpoint?: string;
}

function endpointUrl(value: string | undefined, variable: string): string | undefined {
  if (!value) return undefined;

  const url = URL.parse(value);
  if (
    !url || !["http:", "https:"].includes(url.protocol) || url.username || url.password
    || url.pathname !== "/" || url.search || url.hash
  ) {
    throw new Error(`${variable} must be an HTTP or HTTPS origin.`);
  }
  return url.origin;
}

export function readStorageConfig(env: Record<string, string | undefined> = process.env): StorageConfig {
  const bucket = env.S3_BUCKET;
  if (!bucket || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error("Set S3_BUCKET to a 3–63 character bucket name using lowercase letters, digits and hyphens.");
  }

  const endpoint = endpointUrl(env.S3_ENDPOINT, "S3_ENDPOINT");
  const publicEndpoint = endpointUrl(env.S3_PUBLIC_ENDPOINT, "S3_PUBLIC_ENDPOINT");
  if (publicEndpoint !== undefined && endpoint === undefined) {
    throw new Error("S3_PUBLIC_ENDPOINT requires S3_ENDPOINT for the same object store.");
  }

  const pathStyle = env.S3_FORCE_PATH_STYLE;
  if (pathStyle && pathStyle !== "true" && pathStyle !== "false") {
    throw new Error("S3_FORCE_PATH_STYLE must be true or false.");
  }

  return {
    bucket,
    region: env.AWS_REGION || "us-east-1",
    forcePathStyle: pathStyle ? pathStyle === "true" : endpoint !== undefined,
    ...(endpoint === undefined ? {} : { endpoint }),
    ...(publicEndpoint === undefined ? {} : { publicEndpoint }),
  };
}

export function createStorageClients(config: StorageConfig) {
  const options: S3ClientConfig = {
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    ...(config.endpoint === undefined ? {} : {
      endpoint: config.endpoint,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    }),
  };

  const client = new S3Client(options);
  // Sign the browser host without SDK-generated checksums for bytes the API never receives.
  const signingEndpoint = config.publicEndpoint ?? config.endpoint;
  const presigningClient = config.endpoint !== undefined && signingEndpoint === config.endpoint
    ? client
    : new S3Client({
      ...options,
      ...(signingEndpoint === undefined ? {} : { endpoint: signingEndpoint }),
      requestChecksumCalculation: "WHEN_REQUIRED",
    });

  return { bucket: config.bucket, client, presigningClient };
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Build a stable object key from server-owned IDs. Renames and moves leave version keys intact. */
export function versionObjectKey(ownerId: string, versionId: string): string {
  if (!uuid.test(ownerId) || !uuid.test(versionId)) {
    throw new Error("Object keys require UUID owner and version IDs.");
  }
  return `objects/${ownerId.toLowerCase()}/${versionId.toLowerCase()}`;
}

/** The deterministic thumbnail key is also available to the garbage collector before publication. */
export function thumbnailObjectKey(ownerId: string, versionId: string): string {
  return `${versionObjectKey(ownerId, versionId).replace(/^objects\//, "derivatives/")}/thumbnail.webp`;
}

export { createMultipartStorage, type MultipartStorage, type StorageObject, type StoragePart } from "./multipart";
export { createVersionStorage, type CopyVersionSource, type ReadObjectOptions, type VersionStorage } from "./versions";
export { createProcessingStorage, type ProcessingStorage } from "./processing";
