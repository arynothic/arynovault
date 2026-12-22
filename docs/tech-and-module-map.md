# Technology and module map

This map tracks components implemented through Phase 6 and the boundaries established for later work.

## Workspace packages

| Workspace | What and why | Where |
| --- | --- | --- |
| `apps/api` | Fastify on Bun serves REST, checks origins, normalizes errors, and logs requests. | [Server bootstrap](../apps/api/src/server.ts) · [HTTP application](../apps/api/src/app.ts) · [Authentication](../apps/api/src/auth.ts) · [Drive routes](../apps/api/src/drive.ts) · [Upload routes](../apps/api/src/upload-routes.ts) · [Version routes](../apps/api/src/version-routes.ts) · [Share routes](../apps/api/src/share-routes.ts) · [Share service](../apps/api/src/share-service.ts) |
| `apps/web` | Workspace reserved for the Next.js file browser and upload UX. | [Manifest](../apps/web/package.json) |
| `apps/worker` | Workspace reserved for the BullMQ background process. | [Manifest](../apps/worker/package.json) |
| `packages/shared` | Browser-safe Zod schemas, DTOs, and error contracts. | [Auth schemas](../packages/shared/src/auth.ts) · [Share and quota contracts](../packages/shared/src/sharing.ts) · [Error codes](../packages/shared/src/errors.ts) |
| `packages/db` | Postgres.js provides typed queries. Numbered SQL owns schema changes. | [Connection](../packages/db/src/database.ts) · [User queries](../packages/db/src/users.ts) · [Migrations](../packages/db/src/migrate.ts) · [Drive queries](../packages/db/src/drive/items.ts) · [Drive mutations](../packages/db/src/drive/mutations.ts) |
| `packages/storage` | AWS SDK v3 configures S3 and MinIO endpoint routing and builds immutable object keys. | [S3 client](../packages/storage/src/index.ts) · [Multipart adapter](../packages/storage/src/multipart.ts) · [Version storage](../packages/storage/src/versions.ts) |

## Service dependencies

| Technology or service | What and why | Where |
| --- | --- | --- |
| PostgreSQL | Durable users, quota counters, and drive hierarchy. | [Compose](../docker-compose.yml) · [Core migration](../packages/db/migrations/0001_core.sql) |
| Redis and Bun RedisClient | Expiring login sessions, atomic request counters, and readiness. | [Compose](../docker-compose.yml) · [Redis adapter](../apps/api/src/server.ts) · [Session and limiter scripts](../apps/api/src/security-store.ts) |
| MinIO | Local private S3-compatible object store. | [Compose](../docker-compose.yml) · [Image build](../docker/minio/Dockerfile) |
| MinIO init job | Creates the local private bucket and applies the anonymous access policy. | [Init script](../docker/minio/init.sh) |
| Bun Argon2id | Hashes and verifies account and optional share passwords with a per-process concurrency limit. | [Password service](../apps/api/src/passwords.ts) · [Share service](../apps/api/src/share-service.ts) · [Local seed](../packages/db/src/seed.ts) |
| Pino and Fastify CORS | Structured request logging and credentialed browser requests from allowlisted origins. | [HTTP application](../apps/api/src/app.ts) · [Environment validation](../apps/api/src/config.ts) |
| Bun, TypeScript, ESLint | Workspace tooling, strict type checks, lint, build, and tests. | [Root manifest](../package.json) · [Compiler options](../tsconfig.base.json) · [Lint rules](../eslint.config.mjs) |

## Stored state and key patterns

| Name or pattern | Purpose | Code |
| --- | --- | --- |
| `users` | Normalized identity, password hash and exact quota counters. | [Schema](../packages/db/migrations/0001_core.sql) · [User queries](../packages/db/src/users.ts) · [Quota aggregation](../packages/db/src/quota.ts) |
| `drive_items` | Logical files and folders with owner-scoped ancestry, sortable metadata, and Trash markers. | [Core migration](../packages/db/migrations/0001_core.sql) · [Drive migration](../packages/db/migrations/0002_drive.sql) |
| `drive_permissions` | Direct per-user grants. A SQL resolver derives inheritance and a visible root. | [Sharing migration](../packages/db/migrations/0005_sharing.sql) · [Permission evaluator](../packages/db/src/drive/access.ts) · [Sharing writes](../packages/db/src/sharing.ts) |
| `drive_stars` | Per-user item favorites, including shared items. | [Sharing migration](../packages/db/migrations/0005_sharing.sql) · [Drive mutations](../packages/db/src/drive/mutations.ts) |
| `share_links` | Digest-indexed link credentials with audience, scope, expiration, password hash and revocation. | [Sharing migration](../packages/db/migrations/0005_sharing.sql) · [Sharing queries](../packages/db/src/sharing.ts) · [Token service](../apps/api/src/share-service.ts) |
| `drive_activity` | Owner-scoped activity with target snapshots that survive purge. | [Drive migration](../packages/db/migrations/0002_drive.sql) · [Activity writes](../packages/db/src/drive/mutations.ts) |
| `pg_trgm` | Indexes case-insensitive filename substring search. | [Drive migration](../packages/db/migrations/0002_drive.sql) · [Drive queries](../packages/db/src/drive/items.ts) |
| `schema_migrations` | Ordered, checksummed PostgreSQL migration ledger. | [Migration runner](../packages/db/src/migrate.ts) |
| `cloudvault:session:{sha256(token)}` | User ID with an absolute Redis TTL. Only the browser holds the original credential. | [Auth store](../apps/api/src/security-store.ts) |
| `cloudvault:rate:auth:register:ip:{digest}` | Registration attempts per connection address. | [Auth routes](../apps/api/src/auth.ts) · [Atomic counter](../apps/api/src/security-store.ts) |
| `cloudvault:rate:auth:login:ip:{digest}` | Login attempts per connection address. | [Auth routes](../apps/api/src/auth.ts) · [Atomic counter](../apps/api/src/security-store.ts) |
| `cloudvault:rate:auth:login:email:{digest}` | Login attempts per address and normalized email. | [Auth routes](../apps/api/src/auth.ts) · [Atomic counter](../apps/api/src/security-store.ts) |
| `objects/{ownerId}/{versionId}` | Immutable S3 payload key format used by multipart upload and versioning. | [Key builder](../packages/storage/src/index.ts) |
| `upload_sessions`, `upload_parts` | Durable quota reservations, idempotency and verified part metadata. | [Upload repository](../packages/db/src/uploads/index.ts) · [Migration](../packages/db/migrations/0003_uploads.sql) |
| `file_versions`, `upload_outbox` | Immutable payload records and the post-upload worker handoff. | [Publish transaction](../packages/db/src/uploads/settle.ts) · [Migration](../packages/db/migrations/0003_uploads.sql) |
| `cloudvault:upload:progress:{id}` | Short-lived verified part snapshot for progress polling. | [Redis progress](../apps/api/src/upload-progress.ts) |
| `cloudvault:rate:upload:init:{digest}` | Initialization attempts per signed-in actor. | [Upload routes](../apps/api/src/upload-routes.ts) · [Atomic limiter](../apps/api/src/security-store.ts) |
| `cloudvault:rate:share:{lookup,create,list,revoke}:{digest}` | Per-actor sharing and account lookup limits. | [Sharing routes](../apps/api/src/share-routes.ts) · [Atomic limiter](../apps/api/src/security-store.ts) |
| `cloudvault:rate:share:redeem:{ip,password}:{digest}` | Redemption attempts per IP and password attempts per IP plus token digest. | [Sharing routes](../apps/api/src/share-routes.ts) · [Atomic limiter](../apps/api/src/security-store.ts) |
| `version_deletions` | Tombstones for storage cleanup after a historical version is removed. | [Version repository](../packages/db/src/versions/index.ts) · [Version migration](../packages/db/migrations/0004_versions.sql) |
| `derivatives/{ownerId}/{versionId}/` | Per-version preview and thumbnail object prefix, reserved for processing. | [Version migration](../packages/db/migrations/0004_versions.sql) · [Deletion cleanup](../apps/api/src/version-service.ts) |
