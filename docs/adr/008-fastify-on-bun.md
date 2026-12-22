# 008 · Fastify on Bun

**Status** · Accepted for Phase 2. Supersedes the Phase 0 HTTP framework choice.

## Context

The API needs an HTTP router, request lifecycle hooks, bounded body parsing, structured logs, and a test entry point that runs without a listener. The Phase 0 plan named Hono. Fastify and its dependencies were available in the local package cache when Phase 2 started. The package registry was unreachable from the workspace.

## Decision

Use Fastify on Bun, with explicit Zod parsing for shared API fields and Fastify hooks for transport-level policies. Use Fastify injection for HTTP request tests and Bun’s own password and Redis APIs for authentication. Keep PostgreSQL access in the database package.

## Consequences

Fastify provides route encapsulation, Pino logging, CORS support, and request injection. API startup uses Bun’s Node HTTP compatibility layer. The app, auth helpers, and database queries keep separate boundaries so HTTP framework details stay outside shared contracts and persistence. [Fastify server options](https://fastify.dev/docs/latest/Reference/Server/)
