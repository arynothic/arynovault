# HTTP API

The API uses JSON and versioned application routes under `/api/v1`. Health probes are unversioned. Phase 2 exposes authentication and health. Later phases add drive, upload, and sharing domains.

## Requests and errors

Use `Content-Type: application/json` for registration and login, and include an allowed `Origin` on all state-changing requests. Browser clients send requests with credentials enabled. A request body can contain at most 16 KiB. The server returns a UUID in `X-Request-Id` and sends `Cache-Control: no-store`.

Errors use this shape. Field issues appear on validation errors.

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Check the request fields.",
    "requestId": "4bac5cba-fe1b-4dd5-9eb4-676742dcb547",
    "issues": [{ "path": "password", "message": "Too small: expected string to have >=12 characters" }]
  }
}
```

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `BAD_REQUEST` | The request or JSON syntax is invalid. |
| 400 | `VALIDATION_ERROR` | The body fails the route’s Zod schema. |
| 401 | `INVALID_CREDENTIALS` | The email and password could not be verified. |
| 401 | `UNAUTHENTICATED` | A current session is required. |
| 403 | `ORIGIN_NOT_ALLOWED` | The origin is outside the allowlist, or a state-changing request omitted it. |
| 404 | `NOT_FOUND` | The API route does not exist. |
| 409 | `EMAIL_IN_USE` | Registration conflicts with an existing normalized email. |
| 413 | `PAYLOAD_TOO_LARGE` | The body exceeds the byte limit. |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | The route expects a JSON body. |
| 429 | `RATE_LIMITED` | An auth request has exceeded its window. Wait for the `Retry-After` duration in seconds. |
| 500 | `INTERNAL_ERROR` | An unexpected server failure. Use the request ID for troubleshooting. |
| 503 | `DEPENDENCY_UNAVAILABLE` | A required service is unavailable. |
| 503 | `SERVICE_BUSY` | The API is at its concurrent password-operation limit. |

## Authentication

| Method and route | Requirement | Request | Success | Route-specific errors |
| --- | --- | --- | --- | --- |
| `POST /api/v1/auth/register` | Allowed origin | `{ email, displayName, password }` | `201 { user }` | `VALIDATION_ERROR`, `EMAIL_IN_USE`, `RATE_LIMITED` |
| `POST /api/v1/auth/login` | Allowed origin | `{ email, password }` | `200 { user }`, sets session cookie | `VALIDATION_ERROR`, `INVALID_CREDENTIALS`, `RATE_LIMITED` |
| `POST /api/v1/auth/logout` | Allowed origin, optional session cookie | Empty | `204`, expires the local cookie and revokes any supplied current session | `DEPENDENCY_UNAVAILABLE` if Redis cannot revoke a supplied session |
| `GET /api/v1/auth/me` | Current session | Empty | `200 { user }` | `UNAUTHENTICATED` |

The API trims and lowercases email addresses. Registration requires a display name of 1–120 characters after trimming and a password of 12–128 characters. The API uses passwords exactly as supplied. Registration creates the PostgreSQL account and a subsequent login establishes the session. The public user shape is `{ id, email, displayName, createdAt }`, with a UUID and an ISO UTC timestamp.

Login sets an opaque HTTP-only session cookie with a fixed lifetime. Production uses `__Host-cloudvault_session` over HTTPS. Local HTTP uses `cloudvault_session`. The Redis session expires at the same configured age. Logging in again in the same browser replaces its current session. The login and registration rate limits apply before password verification. [Rate limit and cookie configuration](operations.md#authentication-runtime)

### Local auth walkthrough

With the [demo seed](database.md#migrate-and-seed) and API running, set `DEMO_PASSWORD` to the password provided to the seed. The following commands store the session in a temporary cookie jar.

```sh
cloudvault_cookie_jar=$(mktemp)
cloudvault_demo_login=$(bun -e 'console.log(JSON.stringify({email:"demo@example.test",password:process.env.DEMO_PASSWORD}))')
printf '%s' "$cloudvault_demo_login" | curl -fsS \
  -c "$cloudvault_cookie_jar" \
  -H 'Origin: http://localhost:3000' \
  -H 'Content-Type: application/json' \
  --data-binary @- http://localhost:3001/api/v1/auth/login
curl -fsS -b "$cloudvault_cookie_jar" http://localhost:3001/api/v1/auth/me
curl -fsS -X POST -b "$cloudvault_cookie_jar" \
  -H 'Origin: http://localhost:3000' http://localhost:3001/api/v1/auth/logout
rm -f "$cloudvault_cookie_jar"
unset cloudvault_demo_login
```

## Health

| Method and route | Auth | Success | Failure |
| --- | --- | --- | --- |
| `GET /health` | Public | `200 { "status": "ok" }` when the API process serves requests | A stopped process cannot respond. |
| `GET /ready` | Public | `200 { "status": "ready" }` after PostgreSQL checks the user table and Redis answers `PING` | `503 DEPENDENCY_UNAVAILABLE` if either dependency fails or times out. |
