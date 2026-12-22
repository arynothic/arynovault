import { S3Client } from "@aws-sdk/client-s3";
import { expect, test } from "bun:test";
import { createMultipartStorage } from "../src/index";

test("part URLs bind the browser host, upload ID, part number, and Content-Length", async () => {
  const client = new S3Client({
    region: "us-east-1",
    endpoint: "http://localhost:9000",
    forcePathStyle: true,
    credentials: { accessKeyId: "test-fixture", secretAccessKey: "test-fixture-secret" },
    requestChecksumCalculation: "WHEN_REQUIRED",
  });
  try {
    const storage = createMultipartStorage({ bucket: "cloudvault", client, presigningClient: client });
    const signed = new URL(await storage.presign("objects/example", "fixture-upload", 2, 5_242_880, 60));
    expect(signed.origin).toBe("http://localhost:9000");
    expect(signed.pathname).toBe("/cloudvault/objects/example");
    expect(signed.searchParams.get("uploadId")).toBe("fixture-upload");
    expect(signed.searchParams.get("partNumber")).toBe("2");
    expect(signed.searchParams.get("X-Amz-SignedHeaders")?.split(";")).toContain("content-length");
    expect([...signed.searchParams.keys()].some((key) => key.includes("checksum"))).toBe(false);
  } finally {
    client.destroy();
  }
});
