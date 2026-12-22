# 006 · BullMQ worker topology

**Status** · Accepted for Phase 7.

## Context

Checksum verification, image transforms, and cleanup need independent scaling and retry policies. PostgreSQL commits can succeed even when publishing to Redis fails.

## Decision

Deploy a separate Bun worker with a BullMQ queue for file processing and a queue for maintenance. Persist the outbox event in the publication transaction and use deterministic job IDs. Dispatchers use `FOR UPDATE SKIP LOCKED` for concurrent claiming and acknowledge the outbox only after Redis accepts the job. If a version stays pending, look at earlier dispatches again and reopen finished Redis jobs when PostgreSQL still has work.

Use BullMQ Job Schedulers for stale-upload cleanup, Trash collection, quota reconciliation, and optional retention. Limit raster input size, decode dimensions, and per-worker concurrency. Hash ETag-bound streams before creating derivatives. Deterministic derivative keys and a per-version advisory lock let physical cleanup wait for an in-flight derivative write. Expose authenticated aggregate queue counts and use structured logs for job and version IDs. [BullMQ Job Schedulers](https://docs.bullmq.io/guide/job-schedulers/)

## Consequences

Workers restart and scale independently of the HTTP API. Queue delivery is at least once, so races and failed provider calls are handled through version locks, stable keys, and durable results. The API and scheduled jobs share abort and purge operations. Logical deletion releases quota and records storage work in one transaction. Physical deletion can lag and retry without restoring visibility. Inline processing was considered. A worker isolates slow and CPU-heavy operations from upload and browsing latency.
