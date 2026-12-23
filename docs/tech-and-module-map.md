# Technology and module map

This map tracks CloudVault's workspace modules, services, durable records, and runtime key patterns.

## Workspace packages

| Workspace | What and why | Where |
| --- | --- | --- |
| `apps/api` | Fastify on Bun serves REST, checks origins, normalizes errors, and logs requests. | [Server bootstrap](../apps/api/src/server.ts) · [HTTP application](../apps/api/src/app.ts) · [Authentication](../apps/api/src/auth.ts) · [Drive routes](../apps/api/src/drive.ts) · [Upload routes](../apps/api/src/upload-routes.ts) · [Version routes](../apps/api/src/version-routes.ts) · [Share routes](../apps/api/src/share-routes.ts) · [Share service](../apps/api/src/share-service.ts) |
| `apps/web` | Next.js App Router dashboard with account screens, server-fetched drive views, native dialogs, storage usage, and responsive styling. | [Manifest](../apps/web/package.json) · [Drive route](../apps/web/src/app/drive/page.tsx) · [Drive shell](../apps/web/src/app/drive/layout.tsx) · [Theme and styles](../apps/web/src/app/globals.css) |
| `apps/worker` | Bun process that starts BullMQ consumers, publishes dispatches, processes blobs, and reclaims storage. | [Bootstrap](../apps/worker/src/server.ts) · [Config](../apps/worker/src/config.ts) · [File jobs](../apps/worker/src/processing.ts) · [Maintenance jobs](../apps/worker/src/maintenance.ts) |
| `packages/shared` | Browser-safe Zod schemas, DTOs, and error contracts. | [Auth schemas](../packages/shared/src/auth.ts) · [Share and quota contracts](../packages/shared/src/sharing.ts) · [Error codes](../packages/shared/src/errors.ts) |
| `packages/db` | Postgres.js provides typed queries. Numbered SQL owns schema changes. | [Connection](../packages/db/src/database.ts) · [User queries](../packages/db/src/users.ts) · [Migrations](../packages/db/src/migrate.ts) · [Drive queries](../packages/db/src/drive/items.ts) · [Drive mutations](../packages/db/src/drive/mutations.ts) |
| `packages/jobs` | Shared BullMQ queues, retry policy, and object cleanup paths used by both the API and worker. | [Queues](../packages/jobs/src/queues.ts) · [Cleanup](../packages/jobs/src/cleanup.ts) |
| `packages/storage` | AWS SDK v3 configures S3 and MinIO endpoints, builds immutable object keys, and opens worker read streams. | [S3 client](../packages/storage/src/index.ts) · [Multipart adapter](../packages/storage/src/multipart.ts) · [Version storage](../packages/storage/src/versions.ts) · [Processing storage](../packages/storage/src/processing.ts) |
| `docker` | Builds Bun backend and standalone Node web images, prepares local database connection strings, and builds and initializes MinIO. | [Image stages](../docker/Dockerfile) · [Backend entrypoint](../docker/backend-entrypoint.sh) · [MinIO build](../docker/minio/Dockerfile) · [Compose topology](../docker-compose.yml) |
| `tests` and package test directories | Workspace checks, API and SQL scenarios, browser transport tests, and full-stack HTTP smoke verification. | [Workspace tests](../tests/workspaces.test.ts) · [Stack scenario](../tests/e2e/stack.ts) · [Test commands](../package.json) |
| `docs` | Architecture, API, schema, deployment walkthroughs, and decision records. | [Documentation index](../README.md#documentation) |

## Service dependencies

| Technology or service | What and why | Where |
| --- | --- | --- |
| PostgreSQL | Durable users, quota counters, and drive hierarchy. | [Compose](../docker-compose.yml) · [Core migration](../packages/db/migrations/0001_core.sql) |
| Redis and Bun RedisClient | Expiring login sessions, atomic request counters, and readiness. | [Compose](../docker-compose.yml) · [Redis adapter](../apps/api/src/server.ts) · [Session and limiter scripts](../apps/api/src/security-store.ts) |
| BullMQ and ioredis | Retriable jobs, durable scheduling, queue statistics, and worker Redis connections. | [Queue setup](../packages/jobs/src/queues.ts) · [Schedulers](../apps/worker/src/server.ts) · [Queue stats endpoint](../apps/api/src/app.ts) |
| Sharp and libvips | Bounded raster metadata and WebP conversion in the worker process. | [File processor](../apps/worker/src/processing.ts) · [Worker dependencies](../apps/worker/package.json) |
| React and Next.js | Server Components render private lists. Client components manage user actions. Route Handlers forward same-origin browser API traffic in development. | [Server API client](../apps/web/src/lib/server-api.ts) · [Browser client](../apps/web/src/lib/http.ts) · [Next.js configuration](../apps/web/next.config.ts) |
| IndexedDB, Web Locks, and XHR | Persist recovery records, coordinate a recovered transfer across compatible tabs, and send multipart Blobs with byte progress. | [Recovery store](../apps/web/src/lib/uploads/recovery.ts) · [Transfer queue](../apps/web/src/lib/uploads/queue.ts) · [Part client](../apps/web/src/lib/uploads/transfer.ts) · [Upload manager](../apps/web/src/components/uploads/upload-manager.tsx) |
| Native media and readable streams | Render PDF, image, audio, and video previews and read bounded text. | [File inspector](../apps/web/src/components/preview/file-inspector.tsx) · [Renderer](../apps/web/src/components/preview/preview-content.tsx) · [Stream reader](../apps/web/src/lib/object-access.ts) |
| URL fragments | Deliver share tokens to the redemption UI and carry them through sign-in. | [Share links](../apps/web/src/lib/share-link.ts) · [Settings dialog](../apps/web/src/components/sharing/share-dialog.tsx) · [Share page](../apps/web/src/app/share/page.tsx) |
| Tailwind CSS, PostCSS, Geist, and Lucide | Base CSS and utilities, semantic theme tokens, a local variable font, and a shared line icon set. | [PostCSS setup](../apps/web/postcss.config.mjs) · [Global styles](../apps/web/src/app/globals.css) · [File icons](../apps/web/src/components/file-visual.tsx) |
| MinIO | Local private S3-compatible object store. | [Compose](../docker-compose.yml) · [Image build](../docker/minio/Dockerfile) |
| MinIO init job | Creates the local private bucket and applies the anonymous access policy. | [Init script](../docker/minio/init.sh) |
| `migrate` Compose job | Applies checksummed SQL before the API and worker start. | [Compose dependencies](../docker-compose.yml) · [Migration runner](../packages/db/src/migrate.ts) |
| `api` Compose service | Bun process on port 3001 with PostgreSQL and Redis readiness. | [Image stages](../docker/Dockerfile) · [Readiness route](../apps/api/src/app.ts) |
| `worker` Compose service | Bun BullMQ process with a readiness marker created after the broker connections and job schedules are ready. | [Worker bootstrap](../apps/worker/src/server.ts) · [Container probe](../docker-compose.yml) |
| `web` Compose service | Node serves a Next.js standalone build with traced runtime dependencies and static assets. | [Next config](../apps/web/next.config.ts) · [Runtime image](../docker/Dockerfile) |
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
| `drive_activity` | Owner-scoped activity with target snapshots that survive purge and a projection authorized per item. | [Drive migration](../packages/db/migrations/0002_drive.sql) · [Activity writes](../packages/db/src/drive/mutations.ts) · [Per-item index](../packages/db/migrations/0007_item_activity.sql) |
| `pg_trgm` | Indexes case-insensitive filename substring search. | [Drive migration](../packages/db/migrations/0002_drive.sql) · [Drive queries](../packages/db/src/drive/items.ts) |
| `schema_migrations` | Ordered, checksummed PostgreSQL migration ledger. | [Migration runner](../packages/db/src/migrate.ts) |
| `cloudvault:session:{sha256(token)}` | User ID with an absolute Redis TTL. Only the browser holds the original credential. | [Auth store](../apps/api/src/security-store.ts) |
| `cloudvault_theme` | Browser appearance preference cookie. The system color preference applies before an explicit choice. | [Theme state](../apps/web/src/lib/theme.ts) · [Appearance control](../apps/web/src/components/theme-toggle.tsx) |
| IndexedDB `cloudvault-transfers` / `uploads` | Actor-scoped recovery record keyed by actor and request UUID. Stores the fingerprint, target, session identity, chunk plan, and cancel intent. | [Recovery store](../apps/web/src/lib/uploads/recovery.ts) |
| Session storage `cloudvault:restore:{actorId}:{fileId}` | Per-tab request and session identities for retrying a non-destructive restore. | [Version panel](../apps/web/src/components/preview/version-panel.tsx) |
| `cloudvault:rate:auth:register:ip:{digest}` | Registration attempts per connection address. | [Auth routes](../apps/api/src/auth.ts) · [Atomic counter](../apps/api/src/security-store.ts) |
| `cloudvault:rate:auth:login:ip:{digest}` | Login attempts per connection address. | [Auth routes](../apps/api/src/auth.ts) · [Atomic counter](../apps/api/src/security-store.ts) |
| `cloudvault:rate:auth:login:email:{digest}` | Login attempts per address and normalized email. | [Auth routes](../apps/api/src/auth.ts) · [Atomic counter](../apps/api/src/security-store.ts) |
| `objects/{ownerId}/{versionId}` | Immutable S3 payload key format used by multipart upload and versioning. | [Key builder](../packages/storage/src/index.ts) |
| `upload_sessions`, `upload_parts` | Durable quota reservations, idempotency and verified part metadata. | [Upload repository](../packages/db/src/uploads/index.ts) · [Migration](../packages/db/migrations/0003_uploads.sql) |
| `file_versions`, `upload_outbox` | Immutable payload records, processing results, and a transactional worker handoff. | [Publish transaction](../packages/db/src/uploads/settle.ts) · [Outbox and processing queries](../packages/db/src/work/index.ts) · [Worker migration](../packages/db/migrations/0006_workers.sql) |
| `cloudvault:upload:progress:{id}` | Short-lived verified part snapshot for progress polling. | [Redis progress](../apps/api/src/upload-progress.ts) |
| `cloudvault:rate:upload:init:{digest}` | Initialization attempts per signed-in actor. | [Upload routes](../apps/api/src/upload-routes.ts) · [Atomic limiter](../apps/api/src/security-store.ts) |
| `cloudvault:rate:share:{lookup,create,list,revoke}:{digest}` | Per-actor sharing and account lookup limits. | [Sharing routes](../apps/api/src/share-routes.ts) · [Atomic limiter](../apps/api/src/security-store.ts) |
| `cloudvault:rate:share:redeem:{ip,password}:{digest}` | Redemption attempts per IP and password attempts per IP plus token digest. | [Sharing routes](../apps/api/src/share-routes.ts) · [Atomic limiter](../apps/api/src/security-store.ts) |
| `version_deletions` | Tombstones for version pruning, permanent item deletion, and retryable physical cleanup. | [Version repository](../packages/db/src/versions/index.ts) · [Trash purge](../packages/db/src/work/maintenance.ts) · [Deletion cleanup](../packages/jobs/src/cleanup.ts) |
| `derivatives/{ownerId}/{versionId}/thumbnail.webp` | Deterministic, per-version WebP key. | [Key builder](../packages/storage/src/index.ts) · [Derivative writes](../packages/storage/src/processing.ts) · [Deletion cleanup](../packages/jobs/src/cleanup.ts) |
| `cloudvault:jobs:file-processing:*` | BullMQ-managed processing jobs and queue states. Job IDs are `{job-name}-{versionId}`. | [Queue setup](../packages/jobs/src/queues.ts) · [File processor](../apps/worker/src/processing.ts) |
| `cloudvault:jobs:maintenance:*` | BullMQ-managed scheduled jobs, queue states, and scheduler entries. | [Queue setup](../packages/jobs/src/queues.ts) · [Schedulers](../apps/worker/src/server.ts) |

## Worker job map

| Job | Role | Code |
| --- | --- | --- |
| `metadata-extraction` | Stream an ETag-bound read, verify SHA-256, record basic file metadata, and queue eligible raster images. | [File processor](../apps/worker/src/processing.ts) · [Processing storage](../packages/storage/src/processing.ts) |
| `thumbnail-generation` | Produce one bounded WebP thumbnail and publish its version-scoped key. | [File processor](../apps/worker/src/processing.ts) · [Processing queries](../packages/db/src/work/index.ts) |
| `outbox-dispatch` | Claim pending versions with row locks and publish deterministic jobs with replay support. | [Maintenance processor](../apps/worker/src/maintenance.ts) · [Outbox](../packages/db/src/work/index.ts) |
| `stale-upload-reaper` | Abort expired multipart or restore operations, then release quota reservations. | [Maintenance processor](../apps/worker/src/maintenance.ts) · [Upload cleanup](../packages/jobs/src/cleanup.ts) |
| `trash-garbage-collector` | Expire Trash, tombstone removed versions, and reap orphaned objects. | [Maintenance processor](../apps/worker/src/maintenance.ts) · [Purge transactions](../packages/db/src/work/maintenance.ts) |
| `quota-reconciliation` | Recompute exact used and reserved counters under per-owner locks. | [Maintenance processor](../apps/worker/src/maintenance.ts) · [Quota repair](../packages/db/src/work/maintenance.ts) |
| `version-pruning` | Apply optional age and count retention while protecting latest and pinned versions. | [Maintenance processor](../apps/worker/src/maintenance.ts) · [Retention queries](../packages/db/src/versions/index.ts) |
