import { expect, test } from "bun:test";
import { maxUploadObjectBytes, maxUploadPartBytes, maxUploadParts, minUploadPartBytes, uploadInitSchema } from "@cloudvault/shared";
import { multipartPlan, uploadMimeType } from "../src/upload-protocol";

test("multipart planning fits configured S3 part bounds and handles empty objects", () => {
  expect(multipartPlan(0).partCount).toBe(0);
  expect(multipartPlan(1).partCount).toBe(1);

  const part = 8 * 1024 ** 2;
  expect(multipartPlan(part + 1)).toEqual({ chunkSize: part, partCount: 2 });
  const maximum = multipartPlan(maxUploadObjectBytes);
  expect(maximum.partCount).toBeLessThanOrEqual(maxUploadParts);
  expect(maximum.chunkSize).toBeGreaterThanOrEqual(minUploadPartBytes);
  expect(maximum.chunkSize).toBeLessThanOrEqual(maxUploadPartBytes);
  expect(() => multipartPlan(maxUploadObjectBytes + 1)).toThrow("upload size");
});

test("upload names and declared MIME types are validated conservatively", () => {
  const request = { requestId: crypto.randomUUID(), name: "Brief.pdf", size: 1024 };
  expect(uploadInitSchema.parse(request).mimeType).toBe("application/octet-stream");
  expect(uploadInitSchema.safeParse({ ...request, name: "../Brief.pdf" }).success).toBe(false);
  expect(uploadMimeType("Brief.pdf", "application/octet-stream")).toBe("application/pdf");
  expect(uploadMimeType("document.custom", "application/x-custom")).toBe("application/octet-stream");
  expect(() => uploadMimeType("Brief.pdf", "image/png")).toThrow("declared file type");
});
