import { expect, test } from "bun:test";
import { contentDisposition, previewKind } from "../src/preview-policy";

test("content disposition keeps Unicode filenames with a safe ASCII fallback", () => {
  const header = contentDisposition("attachment", "Résumé\r\n \"final\".pdf");
  expect(header).toContain('filename="R_sum___ _final_.pdf"');
  expect(header).toContain("filename*=UTF-8''R%C3%A9sum%C3%A9__%20%22final%22.pdf");
  expect(header).not.toMatch(/[\r\n]/);
});

test("the preview policy keeps script-capable formats out of parser-specific viewers", () => {
  expect(previewKind("image/svg+xml")).toBe("unsupported");
  expect(previewKind("text/html")).toBe("text");
  expect(previewKind("application/json")).toBe("text");
  expect(previewKind("image/png")).toBe("image");
  expect(previewKind("application/pdf")).toBe("pdf");
  expect(previewKind("audio/mpeg")).toBe("audio");
  expect(previewKind("video/mp4")).toBe("video");
});
