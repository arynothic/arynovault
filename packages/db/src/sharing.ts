import type { Collaborator, CollaboratorRole, CreateShareLinkInput, ShareLink } from "@cloudvault/shared";
import type { Database } from "./database";
import { requireDriveAccess } from "./drive/access";
import { DriveError } from "./drive/cursor";
import { lineage, requireItem, type DriveSql } from "./drive/items";
import { appendDriveActivity, lockDriveOwner } from "./drive/mutations";
import { requireVersion } from "./versions";

type LinkRow = Omit<ShareLink, "expiresAt" | "revokedAt" | "createdAt"> & {
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

type RedeemRow = LinkRow & { itemId: string; ownerId: string; passwordHash: string | null };

function linkColumns(sql: DriveSql) {
  return sql`l.id, l.audience, l.scope, (l.password_hash IS NOT NULL) AS "passwordProtected",
    l.expires_at AS "expiresAt", l.revoked_at AS "revokedAt", l.created_at AS "createdAt"`;
}

function publicLink(row: LinkRow): ShareLink {
  return {
    id: row.id, audience: row.audience, scope: row.scope, passwordProtected: row.passwordProtected,
    expiresAt: row.expiresAt?.toISOString() ?? null, revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function publicItem(item: Awaited<ReturnType<typeof requireItem>>, rootId: string) {
  return {
    id: item.id, name: item.name, kind: item.kind, type: item.type, mimeType: item.mimeType,
    sizeBytes: item.sizeBytes?.toString() ?? null, parentId: item.id === rootId ? null : item.parentId,
  };
}

async function activeLink(sql: DriveSql, digest: string): Promise<RedeemRow> {
  const [link] = await sql<RedeemRow[]>`
    SELECT ${linkColumns(sql)}, l.item_id AS "itemId", d.owner_id AS "ownerId", l.password_hash AS "passwordHash"
    FROM share_links l JOIN drive_items d ON d.id = l.item_id
    WHERE l.token_digest = ${digest} AND l.revoked_at IS NULL
      AND (l.expires_at IS NULL OR l.expires_at > clock_timestamp())
  `;
  if (!link) throw new DriveError("NOT_FOUND", "This share link is unavailable.");
  return link;
}

export function createSharingRepository(database: Database) {
  async function ownerWrite<T>(
    ownerId: string, itemId: string, work: (sql: DriveSql, item: Awaited<ReturnType<typeof requireItem>>) => Promise<T>,
  ) {
    return database.begin(async (sql) => {
      await requireDriveAccess(sql, ownerId, itemId, "owner");
      await lockDriveOwner(sql, ownerId);
      return work(sql, await requireItem(sql, ownerId, itemId));
    });
  }

  async function collaborator(sql: DriveSql, itemId: string, userId: string): Promise<Collaborator | undefined> {
    const [row] = await sql<Collaborator[]>`
      SELECT u.id AS "userId", u.email, u.display_name AS "displayName", p.role
      FROM drive_permissions p JOIN users u ON u.id = p.user_id WHERE p.item_id = ${itemId} AND p.user_id = ${userId}
    `;
    return row;
  }

  return {
    assertOwner: (ownerId: string, itemId: string) => requireDriveAccess(database, ownerId, itemId, "owner"),
    async lookup(email: string) {
      const [user] = await database<{ userId: string; email: string; displayName: string }[]>`
        SELECT id AS "userId", email, display_name AS "displayName" FROM users WHERE email = ${email}
      `;
      if (!user) throw new DriveError("NOT_FOUND", "No account uses this email address.");
      return user;
    },
    list(ownerId: string, itemId: string) {
      return database.begin("isolation level repeatable read read only", async (sql) => {
        await requireDriveAccess(sql, ownerId, itemId, "owner");
        const collaborators = await sql<Collaborator[]>`
          SELECT u.id AS "userId", u.email, u.display_name AS "displayName", p.role
          FROM drive_permissions p JOIN users u ON u.id = p.user_id WHERE p.item_id = ${itemId}
          ORDER BY u.email, u.id
        `;
        const links = await sql<LinkRow[]>`
          SELECT ${linkColumns(sql)} FROM share_links l WHERE l.item_id = ${itemId} ORDER BY l.created_at DESC, l.id DESC
        `;
        return { collaborators, links: links.map(publicLink) };
      });
    },
    add(ownerId: string, itemId: string, email: string, role: CollaboratorRole) {
      return ownerWrite(ownerId, itemId, async (sql, item) => {
        const [recipient] = await sql<{ userId: string; email: string; displayName: string }[]>`
          SELECT id AS "userId", email, display_name AS "displayName" FROM users WHERE email = ${email}
        `;
        if (!recipient) throw new DriveError("NOT_FOUND", "No account uses this email address.");
        if (recipient.userId === ownerId) throw new DriveError("FORBIDDEN", "The owner already has access.");
        const previous = await collaborator(sql, itemId, recipient.userId);
        if (previous?.role === role) return previous;

        await sql`
          INSERT INTO drive_permissions (item_id, user_id, role) VALUES (${itemId}, ${recipient.userId}, ${role})
          ON CONFLICT (item_id, user_id) DO UPDATE SET role = excluded.role, updated_at = clock_timestamp()
        `;
        await appendDriveActivity(sql, ownerId, ownerId, item, previous ? "collaborator_changed" : "collaborator_added",
          { userId: recipient.userId, role });
        return { ...recipient, role };
      });
    },
    change(ownerId: string, itemId: string, userId: string, role: CollaboratorRole) {
      return ownerWrite(ownerId, itemId, async (sql, item) => {
        const previous = await collaborator(sql, itemId, userId);
        if (!previous) throw new DriveError("NOT_FOUND", "This direct grant could not be found.");
        if (previous.role !== role) {
          await sql`
            UPDATE drive_permissions SET role = ${role}, updated_at = clock_timestamp()
            WHERE item_id = ${itemId} AND user_id = ${userId}
          `;
          await appendDriveActivity(sql, ownerId, ownerId, item, "collaborator_changed", { userId, role });
        }
        return { ...previous, role };
      });
    },
    revoke(ownerId: string, itemId: string, userId: string) {
      return ownerWrite(ownerId, itemId, async (sql, item) => {
        const [removed] = await sql`
          DELETE FROM drive_permissions WHERE item_id = ${itemId} AND user_id = ${userId} RETURNING user_id
        `;
        if (removed) await appendDriveActivity(sql, ownerId, ownerId, item, "collaborator_removed", { userId });
      });
    },
    createLink(ownerId: string, itemId: string, input: CreateShareLinkInput, digest: string, passwordHash: string | null) {
      return ownerWrite(ownerId, itemId, async (sql, item) => {
        const [created] = await sql<LinkRow[]>`
          INSERT INTO share_links AS l (item_id, token_digest, audience, scope, expires_at, password_hash)
          VALUES (${itemId}, ${digest}, ${input.audience}, ${input.scope}, ${input.expiresAt ?? null}, ${passwordHash})
          RETURNING ${linkColumns(sql)}
        `;
        if (!created) throw new Error("The share link could not be recorded.");
        await appendDriveActivity(sql, ownerId, ownerId, item, "share_link_created",
          { linkId: created.id, audience: created.audience, scope: created.scope });
        return publicLink(created);
      });
    },
    revokeLink(ownerId: string, itemId: string, linkId: string) {
      return ownerWrite(ownerId, itemId, async (sql, item) => {
        const [revoked] = await sql`
          UPDATE share_links SET revoked_at = clock_timestamp()
          WHERE id = ${linkId} AND item_id = ${itemId} AND revoked_at IS NULL RETURNING id
        `;
        if (revoked) await appendDriveActivity(sql, ownerId, ownerId, item, "share_link_revoked", { linkId });
      });
    },
    linkChallenge: (digest: string) => activeLink(database, digest),
    open(digest: string, actorId: string | null, options: {
      itemId?: string | undefined; versionId?: string | undefined; after?: string | undefined;
      action: "browse" | "preview" | "download";
    }) {
      return database.begin("isolation level repeatable read read only", async (sql) => {
        const link = await activeLink(sql, digest);
        if (link.audience === "private") {
          if (actorId === null) throw new DriveError("FORBIDDEN", "Sign in with an account that has access.");
          await requireDriveAccess(sql, actorId, link.itemId);
        }
        if (options.action === "download" && link.scope !== "download") {
          throw new DriveError("FORBIDDEN", "This link does not grant downloads.");
        }

        const { ownerId, itemId: rootId } = link;
        await requireItem(sql, ownerId, rootId);
        const id = options.itemId ?? rootId;
        if (id !== rootId && !(await lineage(sql, ownerId, id)).some((ancestor) => ancestor.id === rootId)) {
          throw new DriveError("NOT_FOUND", "This item is outside the shared location.");
        }
        const selected = await requireItem(sql, ownerId, id);
        const item = publicItem(selected, rootId);
        const { scope, expiresAt } = link;
        if (item.kind === "folder") {
          if (options.action !== "browse") throw new DriveError("NOT_FOUND", "Choose a file inside the shared folder.");
          const rows = await sql<{ id: string; name: string; kind: "folder" | "file"; type: string; sizeBytes: string | null }[]>`
            SELECT id, name, kind, category AS type, size_bytes::text AS "sizeBytes"
            FROM drive_items d WHERE d.owner_id = ${ownerId} AND d.parent_id = ${id} AND d.trashed_at IS NULL
            ${options.after === undefined ? sql`` : sql`AND d.id > ${options.after}`}
            ORDER BY d.id LIMIT 51
          `;
          const children = rows.slice(0, 50);
          return { item, scope, expiresAt, children, nextAfter: rows.length > 50 ? children.at(-1)?.id ?? null : null, version: null };
        }
        // The folder boundary and version association are checked before any object link can be signed.
        const version = options.action === "browse" ? null : await requireVersion(sql, ownerId, id, options.versionId);
        return { item, scope, expiresAt, children: [], nextAfter: null, version };
      });
    },
  };
}

export type SharingRepository = ReturnType<typeof createSharingRepository>;
