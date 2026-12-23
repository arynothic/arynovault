import { createHash, randomBytes } from "node:crypto";
import type { SharingRepository } from "@cloudvault/db";
import { textPreviewMaxBytes, type CreateShareLinkInput, type PreviewKind, type RedeemShareLinkInput, type ShareRedemption } from "@cloudvault/shared";
import type { VersionStorage } from "@cloudvault/storage";
import { ApiError } from "./errors";
import type { PasswordService } from "./passwords";
import { contentDisposition, previewKind } from "./preview-policy";

export function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createShareService(
  repository: SharingRepository,
  storage: VersionStorage,
  passwords: PasswordService,
  readUrlSeconds: number,
) {
  return {
    list: repository.list,
    lookup: repository.lookup,
    add: repository.add,
    change: repository.change,
    revoke: repository.revoke,
    revokeLink: repository.revokeLink,
    async createLink(ownerId: string, itemId: string, input: CreateShareLinkInput) {
      await repository.assertOwner(ownerId, itemId);
      if (input.expiresAt !== undefined && Date.parse(input.expiresAt) <= Date.now()) {
        throw new ApiError(400, "VALIDATION_ERROR", "Choose an expiration time in the future.");
      }
      const token = randomBytes(32).toString("base64url");
      const hash = input.password === undefined ? null : await passwords.hash(input.password);
      return { token, link: await repository.createLink(ownerId, itemId, input, tokenDigest(token), hash) };
    },
    /** Only the scoped object selected by the live link check may become a storage URL. */
    async redeem(actorId: string | null, input: RedeemShareLinkInput): Promise<ShareRedemption> {
      const digest = tokenDigest(input.token);
      const challenge = await repository.linkChallenge(digest);
      if (challenge.audience === "private" && actorId === null) {
        throw new ApiError(403, "FORBIDDEN", "Sign in with an account that has access.");
      }
      if (challenge.passwordHash !== null) {
        if (input.password === undefined) throw new ApiError(401, "SHARE_PASSWORD_REQUIRED", "Enter the share link password.");
        if (!await passwords.verify(input.password, challenge.passwordHash)) {
          throw new ApiError(401, "SHARE_PASSWORD_INVALID", "The share link password is incorrect.");
        }
      }

      const { item, scope, expiresAt, children, nextAfter, version } = await repository.open(digest, actorId, input);
      const details = { item, scope, children, nextAfter };
      if (version === null) return details;

      let kind: PreviewKind = previewKind(version.mimeType);
      let key = version.objectKey;
      let mimeType = version.mimeType;
      let range: string | undefined;
      let truncated = false;

      if (input.action === "download") {
        mimeType = "application/octet-stream";
      } else if (kind === "text") {
        mimeType = "text/plain; charset=utf-8";
        truncated = version.sizeBytes > BigInt(textPreviewMaxBytes);
        if (version.sizeBytes > 0n && (truncated || scope === "view")) {
          range = `bytes=0-${Math.min(Number(version.sizeBytes), textPreviewMaxBytes) - 1}`;
        }
      } else if (scope === "view") {
        // In view scope a raster derivative can be displayed without issuing an original-object URL.
        if (version.thumbnailKey === null || (kind !== "image" && kind !== "video")) {
          kind = "unsupported";
        } else {
          kind = "image";
          key = version.thumbnailKey;
          mimeType = "image/webp";
        }
      }

      const versionDetails = { id: version.id, sizeBytes: version.sizeBytes.toString(), mimeType: version.mimeType };
      if (kind === "unsupported" && input.action !== "download") {
        return { ...details, kind, version: versionDetails, access: null, truncated };
      }

      // Anchor signing to the same clock reading so a slow credentials refresh cannot extend the link's deadline.
      const signingDate = new Date();
      const remaining = expiresAt === null ? readUrlSeconds : Math.floor((expiresAt.getTime() - signingDate.getTime()) / 1000);
      const expiresIn = Math.min(readUrlSeconds, remaining);
      if (expiresIn < 1) throw new ApiError(404, "NOT_FOUND", "This share link is unavailable.");
      let url: string;
      try {
        url = await storage.signRead({
          key, contentType: mimeType, expiresIn, signingDate,
          disposition: contentDisposition(input.action === "download" ? "attachment" : "inline", item.name),
          ...(range === undefined ? {} : { range }),
        });
      } catch {
        throw new ApiError(503, "VERSION_STORAGE_ERROR", "Object storage could not generate this link. Try again.");
      }
      return { ...details, kind, version: versionDetails, access: { url, expiresIn, headers: range ? { Range: range } : {} }, truncated };
    },
  };
}

export type ShareService = ReturnType<typeof createShareService>;
