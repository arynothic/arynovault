import { DeleteObjectCommand, HeadObjectCommand, UploadPartCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { expect, test } from "bun:test";
import { createStorageClients, readStorageConfig, versionObjectKey } from "../src/index";

test.skipIf(process.env.CLOUDVAULT_INTEGRATION !== "1")("MinIO accepts signed browser requests and keeps objects private", async () => {
  const config = readStorageConfig();
  const origin = process.env.WEB_ORIGIN ?? "http://localhost:3000";
  const { bucket, client, presigningClient } = createStorageClients(config);
  const location = { Bucket: bucket, Key: versionObjectKey(crypto.randomUUID(), crypto.randomUUID()) };
  const body = "CloudVault storage smoke test";
  let uploaded = false;

  try {
    const partUrl = await getSignedUrl(presigningClient, new UploadPartCommand({
      ...location,
      UploadId: "cors-preflight-only",
      PartNumber: 1,
    }), { expiresIn: 60 });
    const preflightHeaders = {
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "content-type",
    };
    const preflight = await fetch(partUrl, { method: "OPTIONS", headers: { ...preflightHeaders, Origin: origin } });
    expect(preflight.ok).toBe(true);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    const denied = await fetch(partUrl, {
      method: "OPTIONS",
      headers: { ...preflightHeaders, Origin: "https://disallowed.example.test" },
    });
    expect(denied.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const putUrl = await getSignedUrl(presigningClient, new PutObjectCommand(location), { expiresIn: 60 });
    const response = await fetch(putUrl, { method: "PUT", headers: { Origin: origin }, body });
    uploaded = response.ok;
    expect(response.ok).toBe(true);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    expect(response.headers.get("Access-Control-Expose-Headers")?.toLowerCase().split(/,\s*/)).toContain("etag");

    const metadata = await client.send(new HeadObjectCommand(location));
    expect(metadata.ContentLength).toBe(body.length);

    const unsignedUrl = new URL(putUrl);
    unsignedUrl.search = "";
    const unsigned = await fetch(unsignedUrl);
    expect(unsigned.status).toBe(403);
  } finally {
    try {
      if (uploaded) await client.send(new DeleteObjectCommand(location));
    } finally {
      client.destroy();
      if (presigningClient !== client) presigningClient.destroy();
    }
  }
}, 15_000);
