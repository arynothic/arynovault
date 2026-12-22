import { S3Client } from "@aws-sdk/client-s3";
import { expect, test } from "bun:test";
import { createVersionStorage } from "../src/index";

test("version link signs response headers and a text limit without restricting media ranges", async () => {
  const client = new S3Client({
    region: "us-east-1", endpoint: "http://localhost:9000", forcePathStyle: true,
    credentials: { accessKeyId: "test-fixture", secretAccessKey: "test-fixture-secret" },
  });
  try {
    const storage = createVersionStorage({ client, presigningClient: client, bucket: "cloudvault" });
    const options = {
      key: "objects/user/version", contentType: "text/plain; charset=utf-8",
      disposition: 'inline; filename="notes.txt"', expiresIn: 60,
    };
    const limited = new URL(await storage.signRead({ ...options, range: "bytes=0-262143" }));
    expect(limited.searchParams.get("X-Amz-SignedHeaders")?.split(";")).toContain("range");
    expect(limited.searchParams.get("response-content-type")).toBe(options.contentType);
    expect(limited.searchParams.get("response-content-disposition")).toBe(options.disposition);
    expect(limited.searchParams.get("response-cache-control")).toBe("private, no-store");

    const streamed = new URL(await storage.signRead({ ...options, contentType: "video/mp4" }));
    expect(streamed.searchParams.get("X-Amz-SignedHeaders")?.split(";")).not.toContain("range");
  } finally {
    client.destroy();
  }
});
