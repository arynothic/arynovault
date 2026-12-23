import { apiOrigin } from "../../../../lib/server-api";

const bodyLimit = 16 * 1024;

function failure(status: number, code: string, message: string) {
  return Response.json({ error: { code, message, requestId: crypto.randomUUID() } }, {
    status, headers: { "Cache-Control": "no-store" },
  });
}

async function forward(request: Request, { params }: { params: Promise<{ segments: string[] }> }) {
  const { segments } = await params;
  if (!segments.every((segment) => /^[A-Za-z0-9_-]+$/.test(segment))) {
    return failure(404, "NOT_FOUND", "This API route does not exist.");
  }
  let body: Uint8Array<ArrayBuffer> | undefined;
  try {
    if (request.body) {
      const reader = request.body.getReader();
      const bytes = new Uint8Array(bodyLimit);
      let offset = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.byteLength > bytes.length) {
          await reader.cancel();
          return failure(413, "PAYLOAD_TOO_LARGE", "The request body is too large.");
        }
        bytes.set(value, offset);
        offset += value.byteLength;
      }
      body = bytes.subarray(0, offset);
    }

    const headers = new Headers();
    for (const name of ["Origin", "Cookie", "Content-Type"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const resource = segments.join("/");
    const restoreBatch = request.method === "POST" && /^files\/[^/]+\/versions\/[^/]+\/restore$/.test(resource);
    const upstream = await fetch(`${apiOrigin()}/api/v1/${resource}${new URL(request.url).search}`, {
      method: request.method, headers, cache: "no-store", redirect: "manual",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(restoreBatch ? 135_000 : 60_000)]),
      ...(body === undefined ? {} : { body }),
    });

    const responseHeaders = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    for (const name of ["Content-Type", "Retry-After", "X-Request-Id"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    for (const cookie of upstream.headers.getSetCookie()) responseHeaders.append("Set-Cookie", cookie);
    if (upstream.status >= 300 && upstream.status < 400) {
      return failure(502, "DEPENDENCY_UNAVAILABLE", "The storage API returned an unexpected redirect. Try again.");
    }
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch {
    return failure(503, "DEPENDENCY_UNAVAILABLE", "Unable to reach CloudVault. Try again.");
  }
}

export { forward as GET, forward as POST, forward as PATCH, forward as DELETE };
