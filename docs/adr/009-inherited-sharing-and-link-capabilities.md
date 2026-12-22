# 009 · Inherited permissions and share links

**Status** · Accepted in Phase 6.

## Context

Collaborators need consistent access across drive listings, uploads, and versions. Folder grants need to apply to descendants immediately after a move or role change. Links need independently revocable access with optional passwords and expiration.

## Decision

The owner is intrinsic to each drive item. Store direct Viewer and Editor grants separately and resolve inheritance from the item up. The closest grant decides the role, including an explicit downgrade on a child. Revoking that grant resumes evaluation at the parent. The furthest matching grant sets the visible breadcrumb root. Membership follows folder moves and descendants of a trashed folder stay hidden. The same owner lock serializes ACL and topology writes with version publication.

Give each link a random 256-bit token and store its SHA-256 digest. Hash optional passwords with Argon2id. A public link authorizes the specified read scope within its live root. A private link also requires existing account access at that root. The API validates revocation, expiry, root containment, scope, and version association on redemption. A view link can show bounded text or a raster derivative when available. A download link can return an original-object attachment URL. Keep the storage bucket private and use the shorter of the configured read TTL and the link's remaining lifetime. [OWASP authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) · [AWS presigned URL behavior](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)

## Consequences

Grant changes take effect on the next authorization check without a distributed ACL invalidation path. Recursive evaluation makes access checks proportional to tree depth and global shared views can traverse broad subtrees before paging. Link revocation blocks future redemption. Existing presigned URLs retain their short expiry. Any bytes delivered in a preview can be retained by its recipient. The owner is charged for versions created by collaborators and the audit records the actor who initiated each change.
