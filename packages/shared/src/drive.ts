import { z } from "zod";
import type { DriveRole } from "./sharing";

export const itemIdSchema = z.uuid().toLowerCase();
export const itemKinds = ["folder", "file"] as const;
export const driveCategories = ["folder", "image", "video", "document", "audio", "archive", "other"] as const;

export const driveNameSchema = z.string().trim().min(1).max(255).refine(
  (name) => name !== "." && name !== ".." && !/[\p{Cc}/\\]/u.test(name)
    && new TextEncoder().encode(name).length <= 255,
  "Use a name of at most 255 UTF-8 bytes without slashes or control characters.",
);

export const createFolderSchema = z.strictObject({
  name: driveNameSchema,
  parentId: itemIdSchema.nullable().default(null),
});

export const updateDriveItemSchema = z.strictObject({
  name: driveNameSchema.optional(),
  parentId: itemIdSchema.nullable().optional(),
  starred: z.boolean().optional(),
}).refine(({ name, parentId, starred }) => name !== undefined || parentId !== undefined || starred !== undefined,
  "Provide a name, parentId, or starred value.");

export const copyFolderSchema = z.strictObject({
  parentId: itemIdSchema.nullable().default(null),
  name: driveNameSchema.optional(),
});

export const drivePageSchema = z.strictObject({
  limit: z.string().regex(/^\d{1,3}$/).default("30").transform(Number).pipe(z.int().min(1).max(100)),
  cursor: z.string().min(1).max(2048).optional(),
});

const sortingSchema = drivePageSchema.extend({
  sort: z.enum(["name", "size", "type", "updated"]).optional(),
  order: z.enum(["asc", "desc"]).optional(),
  type: z.enum(driveCategories).optional(),
});

export const driveListSchema = sortingSchema.extend({
  view: z.enum(["folder", "recent", "starred", "shared", "trash"]).default("folder"),
  parentId: itemIdSchema.optional(),
}).refine(({ view, parentId }) => view === "folder" || parentId === undefined,
  "Use parentId with the folder view.");

export const driveSearchSchema = sortingSchema.extend({
  q: z.string().trim().min(1).max(120).refine((q) => !/\p{Cc}/u.test(q), "Use a search term without control characters."),
});

export interface DriveItem {
  id: string;
  parentId: string | null;
  ownerId: string;
  permission: DriveRole;
  name: string;
  kind: (typeof itemKinds)[number];
  type: (typeof driveCategories)[number];
  mimeType: string | null;
  sizeBytes: string | null;
  starred: boolean;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
}

export type Breadcrumb = Pick<DriveItem, "id" | "name" | "kind">;

export const driveActions = [
  "folder_created", "item_renamed", "item_moved", "item_starred", "item_unstarred",
  "item_trashed", "item_restored", "item_purged", "folder_copied", "folder_purged", "file_uploaded", "version_uploaded", "version_restored", "version_deleted",
  "collaborator_added", "collaborator_changed", "collaborator_removed", "share_link_created", "share_link_revoked",
] as const;

export interface ActivityEvent {
  id: string;
  actorId: string | null;
  itemId: string;
  itemName: string;
  action: (typeof driveActions)[number];
  details: Record<string, string | number | null>;
  occurredAt: string;
}

export interface ItemActivityEvent {
  id: string;
  actor: "you" | "member" | "system";
  action: ActivityEvent["action"];
  versionNumber: number | null;
  occurredAt: string;
}

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

export type DriveListQuery = z.infer<typeof driveListSchema>;
export type DriveSearchQuery = z.infer<typeof driveSearchSchema>;
export type DrivePageQuery = z.infer<typeof drivePageSchema>;
export type CreateFolderInput = z.infer<typeof createFolderSchema>;
export type UpdateDriveItemInput = z.infer<typeof updateDriveItemSchema>;
export type CopyFolderInput = z.infer<typeof copyFolderSchema>;
