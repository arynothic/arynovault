# 006 · BullMQ worker topology

**Status** · Accepted for Phase 7.

## Context

Checksum verification, image transforms, and cleanup need independent scaling and retry policies. PostgreSQL commits can succeed even when publishing to Redis fails.

## Decision

Deploy a separate Bun worker with a BullMQ queue for file processing and a queue for maintenance. Persist an outbox event in the metadata transaction and use deterministic job IDs for dispatch. Make consumers safe to repeat using stored metadata, resource claims, and deterministic derivative keys. Acknowledge dispatched outbox rows only after publishing succeeds.

Schedule stale-upload cleanup, trash collection, quota reconciliation, and retention through BullMQ. Limit concurrency and image decode dimensions. Stream reads for checksum verification. Surface job counts and failures through an authenticated endpoint and use structured logs containing job and entity IDs.

## Consequences

Workers can restart and scale independently of the HTTP API. Queue delivery is at least once, so durable job effects must be idempotent. Delayed jobs and Redis failures require observability and replay. Inline processing was considered. A worker isolates slow and CPU-heavy operations from upload and browsing latency.
