# 003 · Quota reservation and locking

**Status** · Accepted for Phases 4, 6, and 7.

## Context

Concurrent uploads, copies, restores and purges may affect the same owner’s storage budget. An editor’s upload into a shared folder is charged to the owner of the destination.

## Decision

Use PostgreSQL byte counters and an immutable expected size in each reservation. In one transaction, lock the billed owner's row with `SELECT ... FOR NO KEY UPDATE`, check whether used bytes plus reserved bytes plus the new request fit, insert the durable reservation, and increment reserved bytes. This lock excludes other quota writers while remaining compatible with foreign-key references to users as collaborators. Keep provider network calls outside that transaction. [PostgreSQL row-level locks](https://www.postgresql.org/docs/17/explicit-locking.html#LOCKING-ROWS)

Completion moves the reservation into used bytes in the same transaction as recording the version. Abort or expiry releases the reservation exactly once when the cleanup outcome is resolved. Purge removes retained version bytes from usage in the same transaction that makes those versions unreachable and records durable garbage collection work. Maintain one row lock order for operations that touch both quota and file metadata.

## Consequences

A user’s quota mutations serialize across API replicas and workers. Different users can reserve independently. Byte arithmetic uses PostgreSQL `bigint` and exact integers across the service boundary. Reconciliation recomputes used bytes from retained versions and reserved bytes from live reservations under the same owner lock. Redis-based counters were considered for throughput. PostgreSQL keeps the check and the durable reservation in one transaction.
