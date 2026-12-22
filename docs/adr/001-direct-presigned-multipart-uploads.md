# 001 · Direct presigned multipart uploads

**Status** · Accepted for Phase 4.

## Context

CloudVault needs to preserve upload progress through interrupted connections without sending gigabytes through the HTTP API. The API must authorize every operation and account for the final object size.

## Decision

The API reserves quota, allocates an immutable object key, and persists a session before creating the S3 multipart upload. It issues short-lived URLs for individual part numbers. The browser sends bounded parallel chunks directly to S3 or MinIO, retries failures with backoff, and acknowledges ETags. Keep non-final chunks at least 5 MiB and choose the part size so the file fits in 10,000 parts. Handle zero-byte files as an explicit empty-object case.

The API signs each expected content length and reconciles acknowledgments with paginated S3 `ListParts` results. Browser-to-storage CORS exposes `ETag` to the allowed web origin. The browser persists the session ID and file fingerprint in IndexedDB. It requests fresh URLs for missing parts after a restart.

## Consequences

The API has predictable memory use and bandwidth. Cross-origin storage requires CORS and a browser-reachable endpoint. PostgreSQL and S3 have separate commit boundaries. Short transactions coordinate quota and metadata, while a session advisory lock coordinates provider calls. An upload request UUID deduplicates reservation and an immutable storage key supports recovery by exact prefix. A durable session must record completion or cleanup progress and allow the API and reaper to recover using the original key. ETags identify parts and the completed object version during transfer. A streamed SHA-256 digest verifies bytes after completion.

A single presigned PUT was considered for simplicity. Multipart upload is required to preserve verified progress across interruptions.
