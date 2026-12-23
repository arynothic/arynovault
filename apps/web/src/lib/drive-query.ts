import type { DriveItem } from "@cloudvault/shared";

export const locations = {
  folder: "My Drive",
  recent: "Recent",
  starred: "Starred",
  shared: "Shared with me",
  trash: "Trash",
  activity: "Activity",
  storage: "Storage",
} as const;

export const categoryNames: Record<DriveItem["type"], string> = {
  folder: "Folders", image: "Images", video: "Videos", document: "Documents", audio: "Audio", archive: "Archives", other: "Other",
};

export const sortOptions = { name: "Name", updated: "Modified", size: "Size", type: "Type" } as const;
export type DriveLocation = keyof typeof locations;
type SortKey = keyof typeof sortOptions;
export type BrowserQuery = {
  view: DriveLocation;
  folder: string | null;
  layout: "list" | "grid";
  q: string;
  type: DriveItem["type"] | null;
  sort: SortKey | null;
  order: "asc" | "desc" | null;
  cursor: string | null;
};

export const defaultQuery: BrowserQuery = {
  view: "folder", folder: null, layout: "list", q: "", type: null, sort: null, order: null, cursor: null,
};

export function driveHref(query: BrowserQuery = defaultQuery, change?: Partial<BrowserQuery>): string {
  const merged = change ? { ...query, cursor: null, ...change } : query;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(merged)) {
    if (value && value !== defaultQuery[key as keyof BrowserQuery]) params.set(key, value);
  }
  return params.size ? `/drive?${params}` : "/drive";
}

export function effectiveSort(query: BrowserQuery) {
  const sort = query.sort ?? (query.view === "folder" && !query.q ? "name" : "updated");
  return { sort, order: query.order ?? (sort === "updated" ? "desc" : "asc") } as const;
}
