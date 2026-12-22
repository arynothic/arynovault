# 005 · Redis and PostgreSQL responsibilities

**Status** · Accepted for Phases 2, 4, 6, and 7.

## Context

The system needs fast access to sessions and upload progress, with durable accounting across Redis eviction, restarts, and service failures.

## Decision

PostgreSQL owns users, permissions, file versions, quota, durable upload sessions, part records, audit entries, and outbox records. S3 owns payload bytes and provides authoritative multipart observations. Redis stores expiring login sessions keyed by digests of opaque browser tokens, atomic rate limits, provisional progress, and BullMQ state. Keep ACL evaluation on the database path so new grants and revocations take effect on the next authorization check.

Issue session IDs with a secure random generator, rotate the current browser session using one Redis operation on login, and invalidate the Redis record on logout. Use Bun’s Argon2id password API. Share links use independent credentials stored as digests in PostgreSQL, with redemption limits in Redis.

## Consequences

Lost progress cache keys can be rebuilt from PostgreSQL and S3. Lost Redis sessions require reauthentication. Authenticated mutations and rate-limited routes fail closed when their Redis dependencies are unavailable. Configure a no-eviction policy for Redis keys that underpin BullMQ and auth. The outbox preserves work that has committed when Redis is unavailable. A fully PostgreSQL-backed sessions and queue architecture was considered. Redis matches the requested operational model and supports short-lived data with natural expiry.
