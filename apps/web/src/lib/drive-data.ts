import "server-only";

import { driveCategories, itemIdSchema, type Breadcrumb, type CursorPage, type DriveItem, type QuotaBreakdown } from "@cloudvault/shared";
import { cache } from "react";
import { redirect } from "next/navigation";
import { locations, sortOptions, type BrowserQuery, type DriveLocation } from "./drive-query";
import { RequestError } from "./http";
import { serverApi } from "./server-api";

export const getQuota = cache(() => serverApi<QuotaBreakdown>("quota"));

export function readDriveQuery(params: Record<string, string | string[] | undefined>): BrowserQuery {
  const value = (key: string) => typeof params[key] === "string" ? params[key] : undefined;
  const view = value("view");
  const folder = itemIdSchema.safeParse(value("folder"));
  const location = view && Object.hasOwn(locations, view) ? view as DriveLocation : "folder";
  const q = (value("q") ?? "").replace(/\p{Cc}/gu, "").trim().slice(0, 120);
  const sort = value("sort");
  const order = value("order");
  const cursor = value("cursor");
  return {
    view: q ? "folder" : location,
    folder: !q && location === "folder" && folder.success ? folder.data : null,
    layout: value("layout") === "grid" ? "grid" : "list",
    q,
    type: driveCategories.find((kind) => kind === value("type")) ?? null,
    sort: sort && Object.hasOwn(sortOptions, sort) ? sort as keyof typeof sortOptions : null,
    order: order === "asc" || order === "desc" ? order : null,
    cursor: cursor && cursor.length <= 2048 ? cursor : null,
  };
}

export function browseResource(query: BrowserQuery): string {
  const params = new URLSearchParams({ limit: "24" });
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.view === "activity") return `activity?${params}`;
  if (query.sort) params.set("sort", query.sort);
  if (query.order) params.set("order", query.order);
  if (query.type) params.set("type", query.type);
  if (query.q) {
    params.set("q", query.q);
    return `search?${params}`;
  }
  params.set("view", query.view);
  if (query.folder) params.set("parentId", query.folder);
  return `drive/items?${params}`;
}

export async function loadBrowser(query: BrowserQuery) {
  const folder = query.view === "folder" && query.folder && !query.q ? query.folder : null;
  const quickAccess = query.view === "folder" && !query.folder && !query.q && !query.type && !query.cursor;
  try {
    const [page, breadcrumbs, activeFolder, recent] = await Promise.all([
      serverApi<CursorPage<DriveItem>>(browseResource(query)),
      folder ? serverApi<{ items: Breadcrumb[] }>(`drive/items/${folder}/breadcrumbs`) : null,
      folder ? serverApi<{ item: DriveItem }>(`drive/items/${folder}`) : null,
      quickAccess ? serverApi<CursorPage<DriveItem>>("drive/items?view=recent&limit=3").catch(() => null) : null,
    ]);
    return { page, breadcrumbs: breadcrumbs?.items ?? [], folder: activeFolder?.item ?? null, recent: recent?.items ?? [] };
  } catch (error) {
    if (error instanceof RequestError && error.status === 401) redirect("/sign-in");
    throw error;
  }
}
