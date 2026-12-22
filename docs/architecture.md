# Architecture plan

This document describes the target system. Phase 1 implements the PostgreSQL schema, storage client, and local Compose infrastructure. Each domain phase adds its implemented contracts and verification results here.

```mermaid
flowchart TD
    B["Browser and IndexedDB"]
    W["Next.js App Router and same-origin API ingress"]
    A["Hono API on Bun"]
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

The production browser and the API ingress share an origin. The API issues opaque session tokens in HTTP-only, Secure, SameSite=Lax cookies with server-side Redis TTLs. Local HTTP development uses a development-only cookie configuration. Unsafe authenticated requests validate their origin. Authenticated responses use private, non-cacheable semantics where required.

The storage API applies a central permission evaluator to resource operations. For a registered collaborator, the closest applicable grant wins, including a direct grant on the item. The owner retains full access. Viewers read metadata and allowed content. Editors can modify authorized content and owners manage ACLs, shares, and permanent deletion. Link credentials grant only their explicit view or download scope and do not grant membership. Every link redemption checks expiration and revocation before issuing any short-lived read URL.

## Failure and recovery targets

| Event | Recovery |
| --- | --- |
| Part transfer or acknowledgment interrupted | List S3 parts, validate their sizes, and retry only incomplete or invalid parts. |
| Browser refresh | Recover the durable session ID and file fingerprint from IndexedDB. Verify the chosen local file and reconcile with S3 before resuming. |
| Duplicate completion or lost response | Return the committed result keyed by upload session. After an ambiguous S3 outcome, verify the unique target object before finalizing metadata. |
| S3 abort fails or races with completion | Preserve a durable cleanup state, retry provider operations, and reconcile the terminal outcome before releasing reservations. |
| Worker process stops mid-job | Retry with bounded concurrency and backoff. Use idempotent job outputs and record durable processing state. |
| Queue publish interrupted after database commit | Re-dispatch the committed outbox event. Consumers handle duplicate delivery. |

The [architecture decisions](../README.md#documentation) define the trade-offs. The multipart, restore, quota, sharing, and garbage collection sequence diagrams will accompany their implementation phases.
