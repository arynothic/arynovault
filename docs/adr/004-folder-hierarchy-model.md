# 004 · Folder hierarchy

**Status** · Accepted for Phases 1, 3, and 6.

## Context

Drive items need deep nesting, breadcrumb queries, moves, indexed child listing, and inherited ACL lookup. Moves must preserve an acyclic hierarchy even when concurrent requests change ancestors.

## Decision

Store an adjacency list with a nullable `parent_id` and a common item identity for files and folders. Keep owner and parent in the main child-list indexes and require same-owner ancestry. Ordinary browsing uses parent-scoped keyset pagination with the item ID as the final tie-breaker. Cursor sort timestamps retain PostgreSQL microsecond precision during round trips. PostgreSQL recursive CTEs traverse ancestors and descendants for breadcrumbs, effective permissions, and cycle checks.

Lock the owner row before topology mutations and check the destination’s type, ownership, visibility, and ancestor chain inside the move transaction. Let a subtree become unreachable while an ancestor is in Trash. Preserve explicit descendant trash state so restoring a parent does not also restore independently trashed descendants.

## Consequences

Moves update a single parent link and leave object keys intact. The owner lock orders moves, ACL writes, quota reservations, and upload publication. Ancestor checks take work proportional to depth. Global shared views traverse reachable subtrees with deduplication. A materialized path would make subtree queries faster at the cost of subtree path rewrites and added coordination during moves. Measure recursive traversal on representative deep and broad trees before introducing a derived path index.
