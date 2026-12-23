# CloudVault

CloudVault is a distributed file storage project with a Google Drive–inspired workspace. It is designed to demonstrate direct, resumable uploads, immutable file versions, transactional quotas, and recoverable background processing.

The local Compose stack runs the dashboard, API, and worker alongside PostgreSQL, Redis, and MinIO. Sign in to browse My Drive, Recent, Starred, Shared with me, Trash, and Activity.

## Engineering highlights

- **Resumable multipart uploads.** The browser sends chunks directly to object storage. PostgreSQL records upload sessions and S3 lists the parts it has received. After refreshing, reselect the original file to send only missing parts.
- **Immutable versions.** Every version has its own object key. Restoring a historical version copies its bytes into a new latest version and leaves the original history intact. Current and historical bytes are reported separately.
- **Atomic quota enforcement.** The owner’s PostgreSQL row serializes reservations, completion, and reclamation. Trash and history count toward usage until purged.
- **Scoped sharing.** Direct grants can override inherited folder access. Owners can issue public or collaborator-only links with expiration, password protection, and download controls.
- **Recoverable processing.** A transactional outbox feeds the Bun worker. The worker streams SHA-256 verification, generates bounded WebP thumbnails, and schedules upload cleanup, Trash collection, quota repair, and optional version pruning.

## Architecture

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

Install Docker with Compose V2. Copy [.env.example](.env.example) to `.env` and fill in `POSTGRES_PASSWORD` and `MINIO_ROOT_PASSWORD`. Run from the repository root.

```sh
docker compose up -d --build --wait
docker compose ps -a
```

Open [CloudVault on localhost](http://localhost:3000), create an account, and choose **Upload files** in My Drive. Compose applies migrations and creates the private bucket before starting the API and worker. See the [operations guide](docs/operations.md#local-compose-stack) for ports, local development, and scaling.

For the local demo account, install Bun 1.5+ and Node.js 22.13+ on the 22.x line or Node.js 24+. Set `DATABASE_URL` to the published PostgreSQL database and `DEMO_PASSWORD=cloudvault-demo-local` in `.env`, then seed.

```sh
bun install --frozen-lockfile
bun run db:seed
```

Sign in as `demo@example.test` with the configured demo password. The seed adds two sample folders. Press Ctrl+K or Cmd+K to focus search. The [local API walkthrough](docs/api.md#local-auth-walkthrough) and [multipart walkthrough](docs/api.md#resume-walkthrough) show the same workflows over HTTP.

In a writable folder, choose **Upload files** or drop files into the workspace. Open a live file to view its preview, details, versions, and activity. Use **Share** in the item menu to manage people and links. The [dashboard design guide](docs/dashboard-design.md) describes the screens and a manual walkthrough. Run `bun run build:web` to produce the web build.

Run `bun run check` for lint, type checks, and unit tests. With Compose running, use `bun run test:e2e` for upload recovery, version restore, share revocation, and thumbnail generation. Run `bun run test:integration` with the host connection variables filled in to exercise the infrastructure suites. [Testing commands and prerequisites](docs/operations.md#testing-and-troubleshooting)

GitHub Actions runs the checks, builds, Compose integration suites, and full-stack smoke test on pull requests and pushes to `main`. The workflow can also run manually from the Actions tab. [CloudVault CI workflow](.github/workflows/ci.yml)

## Milestones

- [x] Phase 0. Planning, workspace scaffold, and tooling
- [x] Phase 1. Compose infrastructure, database migrations, seed, and S3 client
- [x] Phase 2. Authentication, security, and API core
- [x] Phase 3. Folder hierarchy, file metadata, search, and activity
- [x] Phase 4. Resumable multipart uploads
- [x] Phase 5. Immutable versions, downloads, and previews
- [x] Phase 6. Sharing, permissions, and quota breakdown
- [x] Phase 7. Background processing and garbage collection
- [x] Phase 8. Dashboard, drive views, and responsive UI
- [x] Phase 9. Upload manager, version history, previews, and sharing interfaces
- [x] Phase 10. Dashboard audit, standalone web build, full-stack Compose, and end-to-end smoke scenario
- [ ] Live Docker and interactive browser verification on a host with Docker and browser access

## Documentation

- [Architecture](docs/architecture.md)
- [HTTP API](docs/api.md)
- [Technology and module map](docs/tech-and-module-map.md)
- [Database schema and migrations](docs/database.md)
- [Local operations and S3 setup](docs/operations.md)
- [Dashboard design guide](docs/dashboard-design.md)
- [ADR 001 · Direct multipart uploads](docs/adr/001-direct-presigned-multipart-uploads.md)
- [ADR 002 · Immutable versions and restores](docs/adr/002-immutable-version-object-keys-and-restore-strategy.md)
- [ADR 003 · Quota reservation and locking](docs/adr/003-quota-reservation-and-locking.md)
- [ADR 004 · Folder hierarchy](docs/adr/004-folder-hierarchy-model.md)
- [ADR 005 · Redis and PostgreSQL responsibilities](docs/adr/005-redis-vs-postgresql-state-split.md)
- [ADR 006 · BullMQ worker topology](docs/adr/006-bullmq-worker-topology.md)
- [ADR 007 · SQL migrations and typed queries](docs/adr/007-sql-migrations-and-typed-queries.md)
- [ADR 008 · Fastify on Bun](docs/adr/008-fastify-on-bun.md)
- [ADR 009 · Inherited permissions and share links](docs/adr/009-inherited-sharing-and-link-capabilities.md)
