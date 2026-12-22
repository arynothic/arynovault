# 002 · Immutable version object keys and restores

**Status** · Accepted for Phases 4 and 5.

## Context

A logical file can have many versions and needs stable historical previews and downloads. Restoration must preserve prior versions and have predictable quota and deletion semantics.

## Decision

Store a monotonically increasing version number and a unique object key for each version. Serialize version allocation and current-version changes using the logical file’s database row. Keep processing state and derivative metadata separate from immutable source fields.

Restore by reserving quota and making a server-side copy to a fresh key, then publishing a new version through the same metadata commit rules as an upload. Use a multipart copy for objects above the provider’s single-copy size limit. Protect the source from pruning while the restore is in progress. Keep a durable record of a copied blob until publishing or cleanup succeeds.

## Consequences

Each version is billed at its full byte size. Restoring increases usage and needs capacity. Historical versions and their derivative objects can be removed independently after checking active references. A reference-counted blob design could save bytes on restores, with added refcount and garbage collection coordination. Independent objects make pruning and quota semantics easier to inspect.
