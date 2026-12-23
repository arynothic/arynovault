# Database

PostgreSQL stores CloudVault’s durable metadata. The schema stores users, exact quota counters, drive metadata, access grants, links, and activity. Upload sessions track transfers and immutable version records identify committed payloads. Processing status, verified SHA-256, extracted metadata, and derivative keys also live on the version record.

```mermaid
erDiagram
    USERS ||--o{ DRIVE_ITEMS : owns
    DRIVE_ITEMS o|--o{ DRIVE_ITEMS : contains
    USERS ||--o{ DRIVE_ACTIVITY : owns
    USERS ||--o{ FILE_VERSIONS : owns
    USERS ||--o{ UPLOAD_SESSIONS : reserves
    USERS ||--o{ UPLOAD_SESSIONS : initiates
    USERS ||--o{ DRIVE_PERMISSIONS : receives
    USERS ||--o{ DRIVE_STARS : marks
    DRIVE_ITEMS ||--o{ DRIVE_PERMISSIONS : grants
    DRIVE_ITEMS ||--o{ DRIVE_STARS : receives
    DRIVE_ITEMS ||--o{ SHARE_LINKS : shares
    DRIVE_ITEMS ||--o{ FILE_VERSIONS : versions
    UPLOAD_SESSIONS ||--o{ UPLOAD_PARTS : verifies
    FILE_VERSIONS ||--o| UPLOAD_OUTBOX : publishes
    USERS ||--o{ VERSION_DELETIONS : records
    USERS {
        uuid id PK
        text email UK
        text display_name
        text password_hash
        bigint quota_bytes
        bigint used_bytes
        bigint reserved_bytes
        timestamptz created_at
    }
    DRIVE_ITEMS {
        uuid id PK
        uuid owner_id FK
        uuid parent_id FK
        drive_item_kind kind
        drive_item_kind parent_kind "Generated folder discriminator"
        text name
        timestamptz created_at
        timestamptz updated_at
        timestamptz trashed_at
        text mime_type
        bigint size_bytes
        text category "Generated file category"
    }
    DRIVE_PERMISSIONS {
        uuid item_id PK,FK
        uuid user_id PK,FK
        drive_role role
        timestamptz created_at
        timestamptz updated_at
    }
    DRIVE_STARS {
        uuid user_id PK,FK
        uuid item_id PK,FK
        timestamptz starred_at
    }
    SHARE_LINKS {
        uuid id PK
        uuid item_id FK
        text token_digest UK
        share_audience audience
        share_scope scope
        text password_hash
        timestamptz expires_at
        timestamptz revoked_at
        timestamptz created_at
    }
    DRIVE_ACTIVITY {
        uuid id PK
        uuid owner_id FK
        uuid actor_id FK
        uuid item_id "Item identity snapshot"
        text item_name
        text action
        jsonb details
        timestamptz occurred_at
    }
    FILE_VERSIONS {
        uuid id PK
        uuid file_id FK
        integer version_number
        text object_key UK
        bigint size_bytes
        uuid restored_from_version_id "History snapshot"
        version_processing_state processing_status
        text processing_error
        text sha256
        jsonb metadata
        text thumbnail_key
        text preview_key
    }
    UPLOAD_SESSIONS {
        uuid id PK
        uuid owner_id FK
        uuid actor_id FK
        uuid request_id
        upload_state state
        bigint expected_size
        uuid restore_source_id "Pin until finished"
        timestamptz expires_at
    }
    UPLOAD_PARTS {
        uuid upload_id PK,FK
        integer part_number PK
        text etag
        bigint size_bytes
        timestamptz verified_at
    }
    UPLOAD_OUTBOX {
        uuid version_id PK,FK
        timestamptz created_at
        timestamptz dispatched_at
    }
    VERSION_DELETIONS {
        uuid version_id PK
        uuid owner_id FK
        text object_key
        timestamptz purged_at
    }
    SCHEMA_MIGRATIONS {
        text filename PK
        text checksum
        timestamptz applied_at
    }
```

## Tables and constraints

| Table | Purpose and invariants |
| --- | --- |
| `users` | Random UUID identity, normalized unique email, display name, and password hash. PostgreSQL rejects negative counters and rejects used plus reserved bytes above the quota. The typed client reads byte counters as JavaScript `bigint` to preserve precision. |
| `drive_items` | One record for each logical folder or file, with a nullable parent for root items. The parent foreign key uses `(owner_id, parent_id, parent_kind)` and a generated `folder` discriminator. This requires the parent to be a folder in the same drive. A check rejects direct self-parenting. The drive mutation transaction rejects longer cycles under the owner row lock. |
| `drive_activity` | Append-only application history for owner-scoped folder and file actions. It retains a target ID and name even after the drive item is purged. |
| `drive_permissions` | One direct Viewer or Editor grant per item and recipient. The recipient index seeds shared-drive listings. Item purge cascades grants. |
| `drive_stars` | Per-user favorite state independent of ownership. The composite key supports personal lookups. The item index supports purge cascades. |
| `share_links` | Per-item capabilities with a unique 64-hex token digest, optional password hash and expiry, and revocation time. The item and creation index supports owner audits. Item purge cascades links. |
| `schema_migrations` | Tracks the filename, SHA-256 checksum of the exact file bytes, and application time. The runner creates the ledger on the first migration. |

The drive-item primary key supports identity lookup. The composite unique key supports the parent foreign key. `drive_items_owner_parent_idx` supports parent references. The partial child indexes cover live folder listings by name, size, type, and update time. Owner-scoped time indexes support recent and Trash queries. A partial GIN trigram index on `lower(name)` supports live filename search. `drive_activity_owner_recent_idx` supports paging through an owner's activity. [PostgreSQL trigram indexing](https://www.postgresql.org/docs/17/pgtrgm.html)

## Drive and activity behavior

- `cloudvault_drive_lineage` walks parent links within one owner and returns depth for breadcrumbs and visibility checks. Folder listings validate the parent and read children within a repeatable-read snapshot.
- `cloudvault_drive_access` returns the nearest applicable role and the furthest visible grant root. Global lists start from the caller's own items and live shared subtrees. The sharing migration moves existing owner favorites into `drive_stars` and drops the old item column.
- `trashed_at` stores the explicit soft-delete time. Live views hide descendants of trashed ancestors, and Trash shows topmost explicitly deleted items. Restoring a parent preserves its descendants' own explicit trash state.
- Logical files can carry MIME type and exact byte size. The generated category drives type filters. Folders have null MIME type and size.
- Folder copy clones visible folders under fresh UUIDs. Permanent deletion requires Trash. The purge transaction blocks active transfers, walks the subtree, records pending object deletion, clears current-version pointers, and removes versions and items. Owners and folders with referenced children use `ON DELETE RESTRICT` so purge handles dependents explicitly.
- Activity records folder creation, rename, move, owner stars, Trash operations, collaborator grants and changes, link creation and revocation, and version changes. Changes and their audit events commit together. Collaborator events carry the signed-in actor ID. Retention events have a null actor and identify the worker policy as their source. Personal favorites remain private.

Item activity uses the `drive_activity_item_recent_idx` index to page by descending occurrence time and ID. The query checks the current item grant and reads its events in one repeatable-read transaction. It returns event type, timestamp, actor category, and optional version number. Personal stars, collaborator changes, and share-link management stay in the owner's activity feed.

## Concurrency

Drive mutations lock the affected owner row with `SELECT ... FOR NO KEY UPDATE` before changing the tree. This serializes quota and topology writers while allowing foreign-key checks on users referenced as collaborators. Upload reservations and file publication use the same ordering. The schema enforces counter bounds as a final consistency check. [ADR 003](adr/003-quota-reservation-and-locking.md)

## Migrate and seed

Start PostgreSQL and export `DATABASE_URL` or set it in the repository’s `.env`. See the [operations guide](operations.md) for local configuration.

```sh
bun run db:migrate
bun run db:seed
```

The runner reads numbered SQL files in [the migrations directory](../packages/db/migrations). The drive migration installs `pg_trgm` in `public`. The migration role needs permission to install it if absent. A transaction-scoped advisory lock serializes concurrent runs. The ledger must match a prefix of the current files and their checksums. The runner applies pending SQL and records it in one transaction. Add a new numbered migration to modify a deployed schema. Reserve non-transactional SQL operations for a separately designed migration mechanism.

The Compose `migrate` service runs the same migration program as `bun run db:migrate`. The API and worker wait for it to exit successfully. The local demo seed remains a separate host command that connects to the published PostgreSQL port. [Compose startup and seeding](operations.md#local-compose-stack)

The local seed requires `DEMO_PASSWORD` and a loopback database URL. It creates the demo user and inserts `Projects` with a nested `Archive` folder. The seed uses fixed UUIDs and preserves existing seed rows and their hashes on rerun. The API login accepts the seeded account. The typed user repository relies on the email uniqueness constraint to resolve concurrent registrations at insert time. It initializes empty quota counters and needs no S3 objects.

## Upload and version tables

The [upload migration](../packages/db/migrations/0003_uploads.sql) and [version migration](../packages/db/migrations/0004_versions.sql) define these records.

| Table | Purpose and invariants |
| --- | --- |
| `upload_sessions` | Billed owner and initiating actor, durable upload state and quota reservation. The request UUID is unique per initiating actor. The session fixes the key, expected size, part count, checksum claim, target, and expiration. Terminal rows retain their result for retry. |
| `upload_parts` | ETag, exact byte size, optional client digest claim, and verification marker per session and part number. The provider snapshot replaces provisional progress. |
| `file_versions` | Immutable payload identity and metadata per file. Unique indexes prevent reuse of the object key or a file’s version number. A trigger protects payload columns. The linked drive item’s `current_version_id` must identify one of its own versions. |
| `version_deletions` | Durable cleanup record keyed by deleted version ID. Retains the raw and derivative keys after metadata deletion and tracks purge time. |
| `upload_outbox` | A pending post-upload event keyed by version ID. Publication creates it with the matching version, audit event, and quota settlement. |

Active sessions include `initializing`, `active`, `completing`, and `aborting`. These states own the reserved bytes. Finished sessions have `completed` or `aborted` state and own no reservation. Completion charges the version to used bytes. Abort releases the reservation after cleanup. The expiry partial index lets the reaper find pending sessions without scanning finished rows. The worker uses `upload_outbox_pending_idx` and `upload_outbox_dispatched_idx` for new and replayable work.

Session-level advisory locks are keyed by the upload ID. Provider operations pin the connection. Transactions cover local database work. Transactions that touch owner quota and upload state take the owner row lock first.

`upload_sessions.restore_source_id` separates restore reservations from browser uploads. The owner row lock serializes pin checks with historical version deletion. Terminal restore rows retain the source ID as audit metadata, independent of source retention. The version payload trigger protects restored-from identity along with the original bytes and metadata. Processing status, measured SHA-256 and the version-scoped derivative keys remain writable for processing.

Version deletion rejects the current version and an active restore source. The deletion transaction removes the historical row, subtracts its bytes, and records object cleanup. The unique payload key and the constrained `derivatives/{ownerId}/{versionId}/` prefix let cleanup address the deleted version’s objects independently.

The [sharing migration](../packages/db/migrations/0005_sharing.sql) backfills upload actors from existing owner IDs. New collaborator uploads use the destination drive's owner for accounting and the signed-in editor as the version uploader. `used_bytes` covers all retained version records, including Trash. The quota endpoint reads counters and current, historical, and trashed version aggregates from the same repeatable-read snapshot.

## Worker state and collection

The [worker migration](../packages/db/migrations/0006_workers.sql) adds JSON `metadata`, a bounded `processing_error` code, and indexes for expired Trash and prior dispatch records. `processing_status` starts at `pending`, changes to `ready` after verification and any thumbnail work, and changes to `failed` on integrity mismatch or exhausted processing retries. The immutability trigger still protects the payload fields. Workers claim outbox rows with `FOR UPDATE SKIP LOCKED` and record `dispatched_at` only after the queue accepts the job. Rows stay attached to their versions and cascade on version deletion.

The garbage collector selects topmost expired Trash roots. Permanent deletion and retention share one transaction that rechecks the root and relevant upload sessions under the owner lock. Live reservations cover unpublished objects until the reaper confirms physical cleanup. `version_deletions` covers purged versions and stores raw and derivative keys until the storage provider confirms removal. The worker's per-version advisory lock serializes physical deletion with derivative writes.

Version pruning keeps the current version, the configured number of newest versions, and sources pinned by active restores. The delete transaction rechecks age, rank, visibility, and pins. Quota reconciliation recomputes totals under the owner lock. If actual bytes exceed quota, the worker reports the discrepancy for operator review because updating those counters would violate the quota constraint.
