# Architecture plan

This document describes the target system. Phase 5 adds version history, provider-side restores, authorized downloads, and previews on top of the upload-based publication model. Each domain phase adds its implemented contracts and verification results here.

```mermaid
flowchart TD
    B["Browser and IndexedDB"]
    W["Next.js App Router and same-origin API ingress"]
    A["Fastify API on Bun"]
    P[("PostgreSQL")]
    R[("Redis")]
    S[("Private MinIO or AWS S3 bucket")]
    Q["Bun worker and outbox dispatcher"]

    B -->|"Dashboard and JSON requests"| W
    W -->|"Authenticated API requests"| A
    B <-->|"Presigned upload parts and downloads"| S
    A -->|"Authorization, transactions, durable upload state"| P
    A -->|"Sessions, rate limiting, progress cache"| R
    A -->|"Initiate, list, complete and abort"| S
    Q -->|"Outbox, durable claims and metadata"| P
    Q <-->|"BullMQ jobs"| R
    Q -->|"Stream objects and write derivatives"| S
```

## Boundaries

| Workspace | Responsibility |
| --- | --- |
| `apps/web` | Render the authenticated file workspace and drive the multipart browser client. |
| `apps/api` | Validate contracts, establish identity and permissions, and orchestrate PostgreSQL and S3. |
| `apps/worker` | Dispatch durable outbox events, process stored versions, and run reconciliation. |
| `packages/shared` | Provide browser-safe Zod schemas, DTOs, and error contracts. |
| `packages/db` | Own SQL migrations, parameterized queries, and transaction helpers. |
| `packages/storage` | Own S3 client construction, object-key rules, streaming, and presigning. |

## Local infrastructure

Docker Compose provides persistent PostgreSQL, Redis, and MinIO services with health checks. A one-shot init job provisions the private MinIO bucket. PostgreSQL applies checked-in SQL under a migration lock, and the S3 client separates the service endpoint from the browser signing endpoint. [Database schema and migrations](database.md) · [Environment and Compose topology](operations.md)

## Authentication and authorization

The browser and production API ingress share an origin. Fastify validates browser origins and rejects state-changing requests without an allowed `Origin`. The API uses HTTP-only, Secure, SameSite=Lax cookies in production. Registration writes a PostgreSQL user with a Bun Argon2id hash. A successful login rotates the current browser’s session and stores the digest of the fresh token in Redis with a fixed TTL. Logout removes that Redis record before expiring the cookie.

```mermaid
sequenceDiagram
    participant Browser
    participant API as Fastify API
    participant Redis
    participant PG as PostgreSQL
    Browser->>API: POST login with allowed Origin
    API->>Redis: Check request limits
    API->>PG: Fetch account by normalized email
    API->>API: Verify Argon2id password
    API->>Redis: Create session and revoke prior token atomically
    API-->>Browser: User metadata and HTTP-only cookie
    Browser->>API: GET current user with cookie
    API->>Redis: Resolve session digest
    API->>PG: Fetch public user fields
    API-->>Browser: User metadata
```

The storage API applies a central permission evaluator to resource operations. For a registered collaborator, the closest applicable grant wins, including a direct grant on the item. The owner retains full access. Viewers read metadata and allowed content. Editors can modify authorized content and owners manage ACLs, shares, and permanent deletion. Link credentials grant only their explicit view or download scope and do not grant membership. Every link redemption checks expiration and revocation before issuing any short-lived read URL.

## Drive hierarchy

The API authenticates requests through the Redis session and scopes drive operations by the PostgreSQL user ID. PostgreSQL stores file and folder metadata in one adjacency list. Breadcrumb and visibility queries follow owner-scoped parent links. The drive locks the owner row before validating destination ancestry. Two concurrent requests moving separate folders therefore evaluate the cycle check in transaction order.

Drive queries page by a requested sort value plus UUID. Folder reads use parent-local indexes, and filename search uses a trigram index. Live views exclude rows in Trash and rows beneath trashed ancestors. Mutations insert activity in the same transaction as the change, so the activity feed reflects committed state. [Hierarchy decision](adr/004-folder-hierarchy-model.md) · [Drive API](api.md#drive-items-and-folders)

## Resumable multipart upload

```mermaid
sequenceDiagram
    participant Browser
    participant API
    participant PG as PostgreSQL
    participant Redis
    participant S3 as S3 or MinIO
    participant Worker as Phase 7 worker

    Browser->>API: Init with request UUID and expected size
    API->>Redis: Check initialization rate
    API->>PG: Lock owner, reserve quota, insert session
    API->>S3: Find or create multipart upload at immutable key
    API->>PG: Save provider upload ID
    Browser->>API: Presign a one-based part
    API-->>Browser: Short-lived URL for exact part bytes
    Browser->>S3: PUT part
    Browser->>API: Acknowledge size and ETag
    Browser->>API: Request status after an interruption
    API->>S3: List all part pages
    API->>PG: Reconcile verified part records
    API->>Redis: Cache verified progress
    API-->>Browser: Verified ranges to skip
    Browser->>API: Complete after all ranges arrive
    API->>PG: Mark session completing
    API->>S3: Complete sorted parts and HEAD the unique object
    API->>PG: Publish version, settle quota, append audit and outbox
    API-->>Browser: Stable file and version IDs
    PG-->>Worker: Durable outbox for verification and media jobs
```

### Atomic quota reservation

```mermaid
sequenceDiagram
    participant A as Request A
    participant B as Request B
    participant PG as PostgreSQL
    A->>PG: Lock owner row
    B->>PG: Wait for the same row
    A->>PG: Check used plus reserved bytes and insert reservation
    A->>PG: Commit
    PG-->>B: Grant lock with updated budget
    B->>PG: Check remaining budget before writing
```

PostgreSQL stores the upload state and reservation before a control-plane call. A session-level PostgreSQL advisory lock serializes provider control for the same upload across API replicas. The API pins its connection during the operation and holds row locks only during its short SQL transactions. When completion succeeds, the final transaction updates metadata, charges bytes, inserts activity, and creates one durable outbox entry. A concurrent request that cannot take the upload lock gets a retryable response.

Redis progress can expire or disappear. The default resume request queries the provider, verifies part lengths, and writes the resulting snapshot to PostgreSQL and Redis. The display polling option reads the cached or durable snapshot. An ETag identifies a storage part. The worker will compare a streamed SHA-256 digest with the optional expected digest.

## File versions and non-destructive restore

```mermaid
sequenceDiagram
    participant Client
    participant API
    participant PG as PostgreSQL
    participant S3 as S3 or MinIO
    Client->>API: Restore an older version with a request UUID
    API->>PG: Authorize file, lock owner, pin source, reserve bytes
    API->>S3: Copy source bytes into a fresh key
    alt More copy parts remain
        API-->>Client: 202 with copied part count
        Client->>API: Retry the same restore request
        API->>S3: Reconcile and copy remaining ranges
    end
    API->>S3: Verify destination identifier and size
    API->>PG: Publish new current version, settle quota, append activity
    API-->>Client: New version identity
    Client->>API: Request authorized historical preview
    API->>PG: Resolve owner and selected version in one snapshot
    API-->>Client: Short-lived, version-specific link
    Client->>S3: GET payload or a byte range
```

A restore reuses the upload reservation and control state machine. It pins its source against deletion and reserves the full source size. The storage provider performs whole-object copies for small versions and resumable multipart copies for large ones. Browser upload routes reject restore reservations. The same publication transaction records a new immutable version and an outbox entry.

Database version deletion removes an old version from the history and frees its accounted bytes. The transaction also retains a tombstone with its unique object and derivative keys for retryable physical cleanup. The current version pointer and sources pinned by active restores are protected. Read URLs are signed only after owner and version checks. Large text previews bind a fixed byte range in the signature. [Version API](api.md#file-versions-and-reads)

## Failure and recovery targets

| Event | Recovery |
| --- | --- |
| Part transfer or acknowledgment interrupted | List S3 parts, validate their sizes, and retry only incomplete or invalid parts. |
| Browser refresh | Recover the durable session ID and file fingerprint from IndexedDB. Verify the chosen local file and reconcile with S3 before resuming. |
| Duplicate completion or lost response | Return the committed result keyed by upload session. After an ambiguous S3 outcome, verify the unique target object before finalizing metadata. |
| S3 abort fails or races with completion | Preserve the aborting state and reservation until the provider confirms cleanup. The same cancel request or a later reaper pass can retry. |
| Restore copy response is lost | Retry the restore request UUID. HEAD verifies a completed destination, and multipart copies resume from the provider’s part list. |
| Historical version object cleanup fails | The version remains outside history, and the durable deletion record keeps its object keys available for retry. |
| Worker process stops mid-job | Retry with bounded concurrency and backoff. Use idempotent job outputs and record durable processing state. |
| Queue publish interrupted after database commit | Re-dispatch the committed outbox event. Consumers handle duplicate delivery. |

The [architecture decisions](../README.md#documentation) define the trade-offs. Sharing and garbage collection sequence diagrams will accompany their implementation phases.
