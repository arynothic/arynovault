# Architecture

The Next.js dashboard uses Fastify for identity, drive metadata, and control of transfers, versions, and sharing. The browser exchanges payload bytes with MinIO or S3. PostgreSQL keeps durable state, and the Bun worker uses BullMQ to process published versions and maintain storage.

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
| `packages/jobs` | Own queue connections, retry and scheduling defaults, and storage cleanup shared by the API and worker. |

## Local infrastructure

Docker Compose provides persistent PostgreSQL, Redis, and MinIO services with health checks. One-shot services apply checked-in SQL under a migration lock and provision the private bucket. The API and worker start after both jobs succeed. The worker's readiness marker follows broker connection and schedule setup. The standalone web process starts once the API is ready. The S3 client separates the internal service endpoint from the browser signing endpoint. [Database schema and migrations](database.md) · [Environment and Compose topology](operations.md)

```mermaid
flowchart LR
    PG["PostgreSQL healthy"] --> M["Migrate succeeds"]
    MinIO["MinIO healthy"] --> B["Bucket initialization succeeds"]
    Redis["Redis healthy"] --> API["API ready"]
    Redis --> W["Worker ready"]
    M --> API
    M --> W
    B --> API
    B --> W
    API --> Web["Standalone web"]
```

## Web dashboard

The App Router renders private lists on the server. It reads CloudVault’s HTTP-only session cookie and passes it to the configured `WEB_API_ORIGIN`. The API authenticates the cookie and authorizes each read. The web application uses request-scoped memoization for the current user and quota and `Cache-Control: no-store` for private data. Folder contents, breadcrumbs, and the active folder grant load in parallel. The root drive also queries a small recent-items page for Quick access.

Browser actions call the same-origin `/api/v1/` route. For local development, a Next.js Route Handler forwards the request to the configured API and returns the session cookie. It preserves the browser’s origin so Fastify can enforce the origin allowlist. Production ingress can serve the API path directly and the web path through Next.js. Search, folder, filter, sort, layout, and pagination state live in the URL. Client components handle selection, menus, dialogs, theme changes, and mutations. [Next.js backend-for-frontend guide](https://nextjs.org/docs/app/guides/backend-for-frontend) · [Dashboard design guide](dashboard-design.md)

The client loads the file inspector and sharing settings when opened. The text renderer loads when it has a text asset. The browser streams a capped text range and uses native PDF and media viewers. Preview URLs use a separate browser-facing storage origin and a no-referrer policy. [Next.js lazy loading](https://nextjs.org/docs/app/guides/lazy-loading)

The share page reads the token from a URL fragment and sends it in the redemption JSON body. Private shares carry the fragment through sign-in. The API enforces the current scope at each folder visit and preview or download request. A tab's non-destructive restore request ID survives refresh through session storage.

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

## Sharing and permission resolution

```mermaid
sequenceDiagram
    participant Client
    participant API
    participant Redis
    participant PG as PostgreSQL
    participant S3 as S3 or MinIO
    alt Account access through drive routes
        Client->>API: Request item, mutation, or version with session cookie
        API->>Redis: Resolve authenticated user
        API->>PG: Find owner or nearest direct or inherited grant
        PG-->>API: Effective role and visible breadcrumb root
        API->>PG: Apply scoped read or recheck editor grant under owner lock
    else Public or private link
        Client->>API: Redeem token and optional password
        API->>Redis: Apply redemption and password limits
        API->>PG: Load active link by token digest
        API->>API: Verify optional Argon2id password
        API->>PG: Recheck active link, private membership, subtree, version and scope
        API-->>Client: Scoped metadata or short-lived read URL
        opt Read URL issued
            Client->>S3: GET authorized bytes or derivative
        end
    end
```

The closest grant sets the collaborator role. The furthest grant sets the breadcrumb root. The owner retains full control. ACL and topology writes use the same owner row lock, so publication can recheck current access after a long transfer. Links grant a separate read capability. Each redemption rechecks expiry, revocation, subtree containment, and the requested version. A revoked link stops subsequent redemptions. Any S3 URL issued before revocation keeps its own short expiry. [Sharing API](api.md#sharing) · [ADR 009](adr/009-inherited-sharing-and-link-capabilities.md)

## Drive hierarchy

The API authenticates requests through the Redis session and resolves drive ownership and grants in PostgreSQL. PostgreSQL stores files and folders in one adjacency list. Breadcrumb and visibility queries follow owner-scoped parent links. The drive locks the owner row before validating destination ancestry. Two concurrent requests moving separate folders therefore evaluate the cycle check in transaction order.

Drive queries page by a requested sort value plus UUID. Folder reads use parent-local indexes, and filename search uses a trigram index. Live views exclude rows in Trash and rows beneath trashed ancestors. Mutations insert activity in the same transaction as the change, so the activity feed reflects committed state. [Hierarchy decision](adr/004-folder-hierarchy-model.md) · [Drive API](api.md#drive-items-and-folders)

## Resumable multipart upload

```mermaid
sequenceDiagram
    participant Browser
    participant API
    participant PG as PostgreSQL
    participant Redis
    participant S3 as S3 or MinIO
    participant Worker as BullMQ worker

    Browser->>Browser: Save request UUID and local file fingerprint in IndexedDB
    Browser->>API: Init with request UUID and expected size
    API->>Redis: Check initialization rate
    API->>PG: Authorize editor, lock billed owner and reserve quota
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
    Browser->>S3: PUT any remaining parts
    Browser->>API: Complete after all ranges arrive
    API->>PG: Mark session completing
    API->>S3: Complete sorted parts and HEAD the unique object
    API->>PG: Recheck uploader access, publish version, settle quota and append audit and outbox
    API-->>Browser: Stable file and version IDs
    PG-->>Worker: Durable outbox for verification and media jobs
```

The browser sends one file at a time, with up to three part transfers in parallel. Each part retry requests a fresh presigned URL. IndexedDB stores the actor, request UUID, target, local fingerprint, and chunk plan. It stores metadata only. The local fingerprint matches name, byte size, modification time, media type, and sampled bytes when Web Crypto is available. The worker's checksum covers the full published object. Where Web Locks are available, a per-transfer lock coordinates recovered sessions across tabs. [Browser upload progress](https://developer.mozilla.org/en-US/docs/Web/API/XMLHttpRequest/upload)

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

The billed owner and the initiating actor can differ. The owner's quota lock serializes uploads from both the owner and collaborators. A unique actor and request UUID pair prevents a replay from claiming a second reservation in another drive. The quota read uses a single database snapshot for counters and version aggregates.

Redis progress can expire or disappear. The default resume request queries the provider, verifies part lengths, and writes the resulting snapshot to PostgreSQL and Redis. The display polling option reads the cached or durable snapshot. An ETag identifies a storage part. The worker streams the finished object to compare its SHA-256 digest with the optional expected digest.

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

## Background processing and garbage collection

```mermaid
sequenceDiagram
    participant API
    participant PG as PostgreSQL
    participant Queue as BullMQ and Redis
    participant Worker
    participant S3 as S3 or MinIO
    API->>PG: Commit version and outbox row with quota settlement
    Queue-->>Worker: Scheduled outbox dispatch
    Worker->>PG: Claim small batch with SKIP LOCKED
    Worker->>Queue: Enqueue metadata by deterministic version job ID
    Worker->>PG: Record dispatch after Redis acknowledges
    Queue-->>Worker: Run metadata extraction
    Worker->>S3: Stream immutable object by ETag
    Worker->>PG: Store digest and inspected metadata
    opt Eligible raster image
        Worker->>Queue: Enqueue thumbnail by version job ID
        Queue-->>Worker: Run thumbnail generation
        Worker->>S3: Read bounded raster and publish immutable WebP
        Worker->>PG: Store derivative key and mark ready
    end
    Queue-->>Worker: Run stale-upload reaper
    Worker->>PG: Find expired sessions and acquire upload lock
    Worker->>S3: Abort multipart and remove unpublished bytes
    Worker->>PG: Release reservation after confirming cleanup
    Queue-->>Worker: Run Trash and orphan collection
    Worker->>PG: Recheck retention and pins, tombstone versions, and release quota
    Worker->>S3: Delete unreferenced raw and derivative objects
    Worker->>PG: Acknowledge physical deletion
```

Processing and physical deletion use the same per-version advisory lock. The deletion transaction enumerates every retained version and releases logical quota before the worker contacts storage. Cleanup also checks the deterministic thumbnail key, which covers a crash between object upload and the metadata update. Every unpublished raw object has a reservation. Every removed published version has a deletion record. The worker can recover both without scanning unrelated bucket keys.

Workers check old outbox rows again when a version has stayed pending for 15 minutes. Existing job IDs coalesce duplicates, and a finished job can be reopened when PostgreSQL still requires work. Terminal failures remain visible in BullMQ and in the version record. Quota reconciliation derives counters from retained versions and active reservations under the same owner lock used by writes. [Worker setup and schedules](operations.md#worker-operations) · [ADR 006](adr/006-bullmq-worker-topology.md)

## Failure and recovery targets

| Event | Recovery |
| --- | --- |
| Part transfer or acknowledgment interrupted | List S3 parts, validate their sizes, and retry only incomplete or invalid parts. |
| Browser refresh | Recover the durable session ID and file fingerprint from IndexedDB. Verify the chosen local file and reconcile with S3 before resuming. |
| Duplicate completion or lost response | Return the committed result keyed by upload session. After an ambiguous S3 outcome, verify the unique target object before finalizing metadata. |
| S3 abort fails or races with completion | Preserve the aborting state and reservation until the provider confirms cleanup. The same cancel request or a later reaper pass can retry. |
| Restore copy response is lost | Retry the restore request UUID. HEAD verifies a completed destination, and multipart copies resume from the provider’s part list. |
| Historical version object cleanup fails | The version remains outside history, and the durable deletion record keeps its object keys available for retry. |
| A collaborator loses editor access mid-upload | Publication rechecks current authorization. The billed owner can abort the reservation, and expiry cleanup can reclaim abandoned state. |
| A link is revoked while a client holds a signed URL | New redemptions fail. The URL expires according to the expiry signed by S3. |
| Worker process stops mid-job | BullMQ recovers stalled jobs. A retry can reuse an already-written thumbnail and verified metadata. |
| Queue publish interrupted after database commit | Retry the pending outbox entry with the same job ID. A pending version also makes an older dispatch eligible for replay. |
| Streamed checksum differs from the upload claim | Store the measured SHA-256, mark the version failed, and retain a failed job for investigation. |
| Object delete fails after Trash collection | The deletion record retains the keys. The next attempt confirms their absence before marking the record purged. |

The [architecture decisions](../README.md#documentation) define the trade-offs.
