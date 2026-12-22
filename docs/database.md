# Database

PostgreSQL stores CloudVault’s durable metadata. The Phase 1 schema establishes users, exact quota counters, and the drive hierarchy. Later migrations extend it with authorization, upload, version, and processing records.

```mermaid
erDiagram
    USERS ||--o{ DRIVE_ITEMS : owns
    DRIVE_ITEMS o|--o{ DRIVE_ITEMS : contains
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
| `drive_items` | One record for each logical folder or file, with a nullable parent for root items. The parent foreign key uses `(owner_id, parent_id, parent_kind)` and a generated `folder` discriminator. This requires the parent to be a folder in the same drive. A check rejects direct self-parenting. Phase 3 adds the transaction that rejects longer cycles. |
| `schema_migrations` | Tracks the filename, SHA-256 checksum of the exact file bytes, and application time. The runner creates the ledger on the first migration. |

The drive-item primary key supports identity lookup. The composite unique key supports the parent foreign key, and `drive_items_owner_parent_idx` supports parent references and equality queries. The partial `drive_items_live_children_idx` supports a folder’s non-trashed child lookup. Later queries add sort-specific and search indexes.

`trashed_at` stores the explicit soft-delete time. The service layer will hide items under trashed ancestors while retaining the child’s own timestamp. Owners and folders with referenced children use `ON DELETE RESTRICT` so purge must explicitly handle dependent records.

## Concurrency

The schema enforces the counter bounds as a final consistency check. In Phase 4, reservations and settlement will lock the billed user row with `SELECT ... FOR UPDATE` and change quota counters in the same transaction as their related state updates. [ADR 003](adr/003-quota-reservation-and-locking.md)

## Migrate and seed

Start PostgreSQL and export `DATABASE_URL` or set it in the repository’s `.env`. See the [operations guide](operations.md) for local configuration.

```sh
bun run db:migrate
bun run db:seed
```

The runner reads numbered files in [packages/db/migrations](../packages/db/migrations/0001_core.sql). A transaction-scoped advisory lock serializes concurrent runs. The ledger must match a prefix of the current files and their checksums. The runner applies pending SQL and records it in one transaction. Add a new numbered migration to modify a deployed schema. Reserve non-transactional SQL operations for a separately designed migration mechanism.

The local seed requires `DEMO_PASSWORD` and a loopback database URL. It creates the demo user and inserts `Projects` with a nested `Archive` folder. The seed uses fixed UUIDs and preserves existing seed rows and their hashes on rerun. The API login accepts the seeded account. The typed user repository relies on the email uniqueness constraint to resolve concurrent registrations at insert time. It initializes empty quota counters and needs no S3 objects.
