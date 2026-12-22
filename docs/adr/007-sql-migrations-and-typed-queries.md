# 007 · SQL migrations and typed queries

**Status** · Accepted for Phase 1.

## Context

The database must support explicit locking, recursive queries, keyset pagination, trigram indexes, checked byte counters, and durable transaction boundaries. Reviewers should be able to read the SQL and see which invariants PostgreSQL enforces.

## Decision

Use numbered, checked-in SQL migrations with an applied-migrations ledger. Serialize migration execution and record each successful transactional migration with its checksum. Use Postgres.js with a small typed query layer in `packages/db`. Parameterize values, define row types at query boundaries, and run integration tests against real PostgreSQL for queries with complex behavior. Keep SQL and application transaction ownership explicit.

## Consequences

Features can use PostgreSQL operators and indexes directly, with predictable transaction semantics. Types at the query layer require manual upkeep when SQL evolves. Drizzle was considered for generated schema types and query construction. Handwritten migrations and typed queries keep the concurrency-sensitive paths visible without a second schema definition.
