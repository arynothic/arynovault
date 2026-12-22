import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { measureObject } from "../src/processing";

async function* split(bytes: Buffer) {
  yield bytes.subarray(0, 3);
  yield bytes.subarray(3);
}

test("stream verification hashes all bytes and reads bounded document metadata", async () => {
  const bytes = Buffer.from("%PDF-1.7\n" + "a".repeat(1024));
  expect(await measureObject(split(bytes), BigInt(bytes.length))).toEqual({
    digest: createHash("sha256").update(bytes).digest("hex"), metadata: { container: "pdf", formatVersion: "1.7" },
  });
  await expect(measureObject(split(bytes), 1n)).rejects.toThrow("exceeds the published size");
  await expect(measureObject(split(bytes), BigInt(bytes.length * 2))).rejects.toThrow("ended before the published size");
});
