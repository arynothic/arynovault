# CloudVault

CloudVault is a distributed file storage project with a Google Drive–inspired workspace. It is designed to demonstrate direct, resumable uploads, immutable file versions, transactional quotas, and recoverable background processing.

**Phase 7** adds a BullMQ worker that verifies uploads, generates WebP thumbnails, and reclaims expired storage. An authenticated queue endpoint reports active, delayed, and failed work.

## Engineering highlights

- **Resumable multipart uploads.** The browser sends chunks directly to object storage. PostgreSQL records upload sessions and S3 lists the parts it has received, so reselecting a file after a refresh can resume at the first missing part.
- **Immutable versions.** Every version has its own object key. Restoring a historical version copies its bytes into a new latest version and leaves the original history intact. Current and historical bytes are reported separately.
- **Atomic quota enforcement.** The owner’s PostgreSQL row serializes reservations, completion, and reclamation. Trash and history count toward usage until purged.
- **Scoped sharing.** Direct grants can override inherited folder access. Owners can issue public or collaborator-only links with expiration, password protection, and download controls.
- **Recoverable processing.** A transactional outbox feeds the Bun worker. The worker streams SHA-256 verification, generates bounded WebP thumbnails, and schedules upload cleanup, Trash collection, quota repair, and optional version pruning.

## Target architecture

```mermaid
flowchart LR
    Browser["Browser"]
    Web["Next.js App Router"]
    API["Fastify API on Bun"]
    DB[("PostgreSQL")]
    Redis[("Redis")]
    Blob[("MinIO or S3")]
    Worker["BullMQ worker on Bun"]

    Browser --> Web
    Web -->|"Same-origin API ingress"| API
    Browser <-->|"Presigned parts and reads"| Blob
    API -->|"Metadata, quota, outbox"| DB
    API -->|"Sessions and rate limits"| Redis
    API -->|"Multipart control"| Blob
    Worker <-->|"Queue and job schedules"| Redis
    Worker -->|"Process and clean objects"| Blob
    Worker -->|"Outbox and processing state"| DB
```

| Layer | Technology | Workspace |
| --- | --- | --- |
| Web | Next.js App Router, TypeScript, Tailwind CSS | [apps/web](apps/web/package.json) |
| HTTP API | Bun, Fastify, Zod | [apps/api](apps/api/package.json) |
| Background jobs | Bun, BullMQ, Redis, Sharp | [apps/worker](apps/worker/package.json) · [packages/jobs](packages/jobs/package.json) |
| Shared contracts | TypeScript and Zod | [packages/shared](packages/shared/package.json) |
| Data | PostgreSQL, SQL migrations, typed Postgres.js queries | [packages/db](packages/db/package.json) |
| Object storage | AWS SDK for JavaScript v3, MinIO locally, S3 in production | [packages/storage](packages/storage/package.json) |
| Tooling | Bun workspaces, TypeScript, ESLint, Bun test | [Root manifest](package.json) |

## Quick start

Install Bun 1.5+ and Node.js 22.13+ on the 22.x line or Node.js 24+. Run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run check
```

Copy [.env.example](.env.example) to `.env` and set local database and MinIO credentials as described in the [operations guide](docs/operations.md#local-compose-infrastructure). Run:

```sh
docker compose up -d --build --wait postgres redis minio
docker compose run --rm --build --no-deps minio-init
bun run db:migrate
bun run db:seed
bun run test:integration
bun run dev:api
```

Run `bun run dev:worker` in a second terminal using the same `.env`. The worker and API share PostgreSQL, Redis, and object storage. See [worker operations](docs/operations.md#worker-operations) for schedules, retention settings, and failure inspection.

The local demo email is `demo@example.test`. For an isolated demo, set `DEMO_PASSWORD=cloudvault-demo-local` before seeding. The seed uses the value supplied in your environment and creates the account and two sample folders. Sign in through the [local API walkthrough](docs/api.md#local-auth-walkthrough) and test a resumable transfer with the [multipart walkthrough](docs/api.md#resume-walkthrough).

Screenshots will be added when the dashboard runs against real API data. The [dashboard design plan](docs/dashboard-design.md) describes the intended layout and interaction states.

## Milestones

- [x] Phase 0. Planning, workspace scaffold, and tooling
- [x] Phase 1. Compose infrastructure, database migrations, seed, and S3 client
- [x] Phase 2. Authentication, security, and API core
- [x] Phase 3. Folder hierarchy, file metadata, search, and activity
- [x] Phase 4. Resumable multipart uploads
- [x] Phase 5. Immutable versions, downloads, and previews
- [x] Phase 6. Sharing, permissions, and quota breakdown
- [x] Phase 7. Background processing and garbage collection
- [ ] Phase 8. Dashboard, drive views, and responsive UI
- [ ] Phase 9. Upload manager, version history, previews, and sharing interfaces
- [ ] Phase 10. Audit, performance, full-stack Compose, and end-to-end verification

## Documentation

- [Architecture plan](docs/architecture.md)
- [HTTP API](docs/api.md)
- [Technology and module map](docs/tech-and-module-map.md)
- [Database schema and migrations](docs/database.md)
- [Local operations and S3 setup](docs/operations.md)
- [Dashboard design plan](docs/dashboard-design.md)
- [ADR 001 · Direct multipart uploads](docs/adr/001-direct-presigned-multipart-uploads.md)
- [ADR 002 · Immutable versions and restores](docs/adr/002-immutable-version-object-keys-and-restore-strategy.md)
- [ADR 003 · Quota reservation and locking](docs/adr/003-quota-reservation-and-locking.md)
- [ADR 004 · Folder hierarchy](docs/adr/004-folder-hierarchy-model.md)
- [ADR 005 · Redis and PostgreSQL responsibilities](docs/adr/005-redis-vs-postgresql-state-split.md)
- [ADR 006 · BullMQ worker topology](docs/adr/006-bullmq-worker-topology.md)
- [ADR 007 · SQL migrations and typed queries](docs/adr/007-sql-migrations-and-typed-queries.md)
- [ADR 008 · Fastify on Bun](docs/adr/008-fastify-on-bun.md)
- [ADR 009 · Inherited permissions and share links](docs/adr/009-inherited-sharing-and-link-capabilities.md)
