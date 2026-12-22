# HTTP API

The API uses JSON and versioned application routes under `/api/v1`. Health probes are unversioned. The API exposes authentication, health, drive metadata, search, and activity. Later phases add uploads, versions, and sharing.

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

## Drive items and folders

All drive routes require a valid session. The API derives the owner from the session and scopes metadata, folders, and activity to that owner's drive.

| Method and route | Request | Success |
| --- | --- | --- |
| `GET /api/v1/drive/items` | Optional `view`, `parentId`, `sort`, `order`, `type`, `limit`, and `cursor` query parameters | `200 { items, nextCursor }` |
| `GET /api/v1/drive/items/:itemId` | Live item UUID | `200 { item }` |
| `GET /api/v1/drive/items/:itemId/breadcrumbs` | Live item UUID | `200 { items: [{ id, name, kind }, ...] }`, ordered from the top-level item to the selected item |
| `POST /api/v1/drive/folders` | `{ name, parentId? }`. A null or omitted parent is the drive root. | `201 { item }` |
| `PATCH /api/v1/drive/items/:itemId` | One or more of `{ name?, parentId?, starred? }`. Set `parentId` to null to move to the root. | `200 { item }` |
| `DELETE /api/v1/drive/items/:itemId` | Item UUID | `204`; moves the item to Trash |
| `POST /api/v1/drive/items/:itemId/restore` | Explicitly trashed item UUID | `200 { item }`; restores the original location |
| `POST /api/v1/drive/items/:itemId/copy` | Live folder UUID, optional `{ name?, parentId? }` | `201 { item }`; copies a tree of visible folders |
| `DELETE /api/v1/drive/items/:itemId/permanent` | Explicitly trashed folder UUID | `204`; permanently removes a folder-only tree |

The folder names accepted by create, rename, and copy contain 1–255 UTF-8 bytes after trimming. Slashes, control characters, `.` and `..` are rejected. Metadata describes logical files. Multipart completion will publish file records in Phase 4. Copy and permanent purge currently accept folder-only trees. Content-backed copies and purges need version, quota, and object-store handling.

The list endpoint defaults to top-level `view=folder`. Supply `parentId` to list a specific live folder's direct children. Other views are `recent` for live items across the drive, `starred` for live favorites, and `trash` for topmost explicitly trashed items. `sort` accepts `name`, `size`, `type`, or `updated`. `order` accepts `asc` or `desc`. Folder listings default to name ascending. Global lists and search default to updated descending. `type` accepts `folder`, `image`, `video`, `document`, `audio`, `archive`, or `other`. `limit` defaults to 30 with a maximum of 100.

Each drive item includes `id`, `parentId`, `name`, `kind`, `type`, `mimeType`, `sizeBytes`, `starred`, `createdAt`, `updatedAt`, and `trashedAt`. Sizes use decimal strings to preserve exact byte counts. A folder or a file with unknown size has a null `sizeBytes` and sorts as zero. Timestamps are ISO UTC strings.

Use the returned `nextCursor` with the same view, filters, and sort. Null means the current page is the last. Cursors preserve exact PostgreSQL sort values and use the item UUID to break ties. Lists read the current drive on each request, so an item that changes its sort value between requests can move to another page.

| Status | Drive error | Meaning |
| --- | --- | --- |
| 400 | `INVALID_CURSOR` | The cursor is invalid or belongs to another list context. |
| 404 | `NOT_FOUND` | The resource is missing or unavailable in the current drive and view. |
| 409 | `MOVE_CYCLE` | The proposed destination belongs to the folder or one of its descendants. |
| 409 | `PARENT_IN_TRASH` | Restore the ancestor before changing the hidden item. |
| 409 | `ITEM_NOT_TRASHED` | The folder must be in Trash before permanent removal. |
| 409 | `FOLDER_HAS_FILES` | The folder tree contains files or the requested operation targets a file. |

## Search and activity

| Method and route | Request | Success |
| --- | --- | --- |
| `GET /api/v1/search` | `q` of 1–120 characters, plus optional `sort`, `order`, `type`, `limit`, and `cursor` | `200 { items, nextCursor }` across live, owned files and folders |
| `GET /api/v1/activity` | Optional `limit` and `cursor` | `200 { items, nextCursor }`, newest first |

Search matches case-insensitive filename substrings. The server treats search wildcard characters literally. Activity records contain `id`, `actorId`, `itemId`, `itemName`, `action`, `details`, and `occurredAt`. Name and identifier snapshots remain available after folder purge. The [database guide](database.md#drive-and-activity-behavior) lists the activity and Trash rules.
