import "server-only";

import type { SessionResponse } from "@cloudvault/shared";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { readApiResponse, RequestError } from "./http";

export function apiOrigin(): string {
  const value = process.env.WEB_API_ORIGIN ?? "http://127.0.0.1:3001";
  const url = new URL(value);
  if (url.href !== `${url.origin}/` || !["http:", "https:"].includes(url.protocol)) {
    throw new Error("WEB_API_ORIGIN must be an HTTP or HTTPS origin.");
  }
  return url.origin;
}

const sessionCookie = cache(async () => {
  const jar = await cookies();
  return ["__Host-cloudvault_session", "cloudvault_session"].flatMap((name) => {
    const value = jar.get(name)?.value;
    return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? [`${name}=${value}`] : [];
  }).join("; ");
});

export async function serverApi<T>(resource: string): Promise<T> {
  const cookie = await sessionCookie();
  const response = await fetch(`${apiOrigin()}/api/v1/${resource}`, {
    headers: { cookie }, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(6000),
  });
  return readApiResponse<T>(response);
}

export const currentUser = cache(async () => {
  if (!await sessionCookie()) return null;
  try {
    return (await serverApi<SessionResponse>("auth/me")).user;
  } catch (error) {
    if (error instanceof RequestError && error.status === 401) return null;
    throw error;
  }
});

export async function requireUser() {
  const user = await currentUser();
  if (!user) redirect("/sign-in");
  return user;
}
