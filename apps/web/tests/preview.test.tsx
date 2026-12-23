import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { highlightSource } from "../src/components/preview/text-preview";
import { readPreviewText, safeObjectUrl } from "../src/lib/object-access";
import { sharePath, shareSignIn, shareToken } from "../src/lib/share-link";

test("text previews stop reading when the byte budget is exceeded", async () => {
  const encoder = new TextEncoder();
  let canceled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(encoder.encode("one")); controller.enqueue(encoder.encode("two")); },
    cancel() { canceled = true; },
  });
  expect(await readPreviewText(new Response(body), 4)).toEqual({ text: "onet", clipped: true });
  expect(canceled).toBe(true);
  expect(await readPreviewText(new Response("∞"), 3)).toEqual({ text: "∞", clipped: false });
});

test("code previews escape file content and object URLs reject unsafe schemes", () => {
  const source = 'const text = "<script>alert(1)</script>"';
  const html = renderToStaticMarkup(<pre>{highlightSource(source, "sample.ts")}</pre>);
  expect(html).toContain("syntax-keyword");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toContain("<script>");
  expect(() => safeObjectUrl("javascript:alert(1)")).toThrow();
  expect(() => safeObjectUrl("https://someone:password@example.test/private")).toThrow();
});

test("share tokens stay in fragments through the sign-in handoff", () => {
  const token = "a".repeat(43);
  expect(sharePath(token)).toBe(`/share#${token}`);
  expect(shareSignIn(token)).toBe(`/sign-in#share=${token}`);
  expect(shareToken(`#share=${token}`, true)).toBe(token);
  expect(shareToken(`#${token}`)).toBe(token);
  expect(shareToken("#share=https://example.test/", true)).toBeNull();
});
