import { expect, test } from "bun:test";
import { createStorageClients, readStorageConfig, versionObjectKey } from "../src/index";

test("stock AWS configuration uses regional S3 addressing", async () => {
  const config = readStorageConfig({ S3_BUCKET: "cloudvault", AWS_REGION: "eu-west-1" });
  expect(config).toEqual({ bucket: "cloudvault", region: "eu-west-1", forcePathStyle: false });
  const { bucket, client, presigningClient } = createStorageClients(config);
  try {
    expect(bucket).toBe(config.bucket);
    expect(await presigningClient.config.requestChecksumCalculation()).toBe("WHEN_REQUIRED");
  } finally {
    client.destroy();
    presigningClient.destroy();
  }
});

test("MinIO uses distinct internal and external hosts and path-style addressing", async () => {
  const config = readStorageConfig({
    S3_BUCKET: "cloudvault",
    S3_ENDPOINT: "http://minio:9000",
    S3_PUBLIC_ENDPOINT: "http://localhost:9000/",
  });
  const { client, presigningClient } = createStorageClients(config);

  try {
    expect(config.forcePathStyle).toBe(true);
    expect(await client.config.endpoint?.()).toMatchObject({ hostname: "minio", port: 9000 });
    expect(await presigningClient.config.endpoint?.()).toMatchObject({ hostname: "localhost", port: 9000 });
  } finally {
    client.destroy();
    presigningClient.destroy();
  }
});

test("invalid storage settings fail before constructing clients", () => {
  expect(() => readStorageConfig({ S3_BUCKET: "../bucket" })).toThrow("S3_BUCKET");
  expect(() => readStorageConfig({ S3_BUCKET: "cloudvault", S3_ENDPOINT: "ftp://minio" })).toThrow("S3_ENDPOINT");
  expect(() => readStorageConfig({ S3_BUCKET: "cloudvault", S3_PUBLIC_ENDPOINT: "http://localhost:9000" }))
    .toThrow("S3_PUBLIC_ENDPOINT");
  expect(() => readStorageConfig({ S3_BUCKET: "cloudvault", S3_FORCE_PATH_STYLE: "maybe" }))
    .toThrow("S3_FORCE_PATH_STYLE");
});

test("version keys use canonical UUID components", () => {
  const owner = "4bac5cba-fe1b-4dd5-9eb4-676742dcb547";
  const version = "298050f3-edcd-4bd7-b6dc-8b9bd91d60c0";
  expect(versionObjectKey(owner.toUpperCase(), version)).toBe(`objects/${owner}/${version}`);
  expect(() => versionObjectKey(owner, "../Archive")).toThrow("UUID");
});
