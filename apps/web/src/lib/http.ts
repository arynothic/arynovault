import type { ErrorResponse } from "@cloudvault/shared";

export class RequestError extends Error {
  constructor(public readonly status: number, public readonly detail?: ErrorResponse["error"], public readonly retryAfter = 0) {
    super(detail?.message ?? "Unable to reach CloudVault. Try again.");
  }
}

export async function readApiResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = await response.json().catch(() => null) as ErrorResponse | null;
    const retry = Number(response.headers.get("Retry-After"));
    throw new RequestError(response.status, body?.error, Number.isFinite(retry) ? Math.max(0, retry) : 0);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function browserApi<T>(resource: string, options?: { method?: string; body?: unknown; signal?: AbortSignal; timeoutMs?: number }): Promise<T> {
  let response: Response;
  const deadline = AbortSignal.timeout(options?.timeoutMs ?? 15_000);
  try {
    response = await fetch(`/api/v1/${resource}`, {
      method: options?.method ?? "GET",
      cache: "no-store",
      signal: options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
      ...(options?.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(options.body) }),
    });
  } catch {
    options?.signal?.throwIfAborted();
    throw new RequestError(503);
  }
  return readApiResponse<T>(response);
}
