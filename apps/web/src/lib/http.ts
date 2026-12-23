import type { ErrorResponse } from "@cloudvault/shared";

export class RequestError extends Error {
  constructor(public readonly status: number, public readonly detail?: ErrorResponse["error"]) {
    super(detail?.message ?? "Unable to reach CloudVault. Try again.");
  }
}

export async function readApiResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = await response.json().catch(() => null) as ErrorResponse | null;
    throw new RequestError(response.status, body?.error);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function browserApi<T>(resource: string, options?: { method?: string; body?: unknown }): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/v1/${resource}`, {
      method: options?.method ?? "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
      ...(options?.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(options.body) }),
    });
  } catch {
    throw new RequestError(503);
  }
  return readApiResponse<T>(response);
}
