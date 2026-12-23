import { z } from "zod";
import { emailSchema } from "./auth";
import { itemIdSchema } from "./drive";
import type { ObjectAccess, PreviewKind } from "./versions";

export type DriveRole = "owner" | "editor" | "viewer";
export const collaboratorRoleSchema = z.enum(["viewer", "editor"]);
export type CollaboratorRole = z.infer<typeof collaboratorRoleSchema>;
export const collaboratorSchema = z.strictObject({ email: emailSchema, role: collaboratorRoleSchema });
export const collaboratorUpdateSchema = z.strictObject({ role: collaboratorRoleSchema });
export const userLookupSchema = z.strictObject({ email: emailSchema });

export const shareAudienceSchema = z.enum(["public", "private"]);
export const shareScopeSchema = z.enum(["view", "download"]);
export type ShareAudience = z.infer<typeof shareAudienceSchema>;
export type ShareScope = z.infer<typeof shareScopeSchema>;

const sharePassword = z.string().min(8).max(128);
export const createShareLinkSchema = z.strictObject({
  audience: shareAudienceSchema.default("public"),
  scope: shareScopeSchema.default("view"),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
  password: sharePassword.optional(),
});

export const redeemShareLinkSchema = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  password: z.string().min(1).max(128).optional(),
  itemId: itemIdSchema.optional(),
  versionId: itemIdSchema.optional(),
  action: z.enum(["browse", "preview", "download"]).default("browse"),
  after: itemIdSchema.optional(),
});
export type CreateShareLinkInput = z.infer<typeof createShareLinkSchema>;
export type RedeemShareLinkInput = z.infer<typeof redeemShareLinkSchema>;

export interface Collaborator {
  userId: string;
  email: string;
  displayName: string;
  role: CollaboratorRole;
}

export interface ShareLink {
  id: string;
  audience: ShareAudience;
  scope: ShareScope;
  passwordProtected: boolean;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface SharedItemSummary {
  id: string;
  name: string;
  kind: "folder" | "file";
  type: string;
  sizeBytes: string | null;
}

export interface ShareRedemption {
  item: SharedItemSummary & { parentId: string | null; mimeType: string | null };
  scope: ShareScope;
  children: SharedItemSummary[];
  nextAfter: string | null;
  kind?: PreviewKind;
  version?: { id: string; sizeBytes: string; mimeType: string };
  access?: ObjectAccess | null;
  truncated?: boolean;
}

export interface QuotaBreakdown {
  quotaBytes: string;
  usedBytes: string;
  reservedBytes: string;
  availableBytes: string;
  currentBytes: string;
  historyBytes: string;
  trashBytes: string;
  categories: Record<"image" | "video" | "document" | "audio" | "archive" | "other", string>;
}
