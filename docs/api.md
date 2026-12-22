# HTTP API

The API uses JSON and versioned application routes under `/api/v1`. Health probes are unversioned. The API exposes authentication, health, drive metadata, search, activity, multipart uploads, and version history. Sharing follows in Phase 6.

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

The folder names accepted by create, rename, and copy contain 1–255 UTF-8 bytes after trimming. Slashes, control characters, `.` and `..` are rejected. Metadata describes logical files. Multipart completion publishes file records. Copy and permanent purge currently accept folder-only trees. Content-backed copies and purges need version, quota, and object-store handling.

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

## Multipart uploads

All upload routes require the owner’s session. Send an allowed `Origin` on mutation requests. The browser sends approved byte ranges directly to the returned object-storage URL, using a `PUT` with the exact part size. The browser supplies the signed `Content-Length` from the Blob body. Read the `ETag` response header after the PUT.

| Method and route | Request | Success |
| --- | --- | --- |
| `POST /api/v1/uploads/init` | `{ requestId, name, size, mimeType?, parentId?, fileId?, sha256?, changeNote? }` | `201` with upload status. Reusing the same request UUID and metadata returns the existing reservation. |
| `GET /api/v1/uploads/:id/status` | Optional `refresh=false` for display polling | `200` with upload status. The default reconciles active parts against S3. |
| `POST /api/v1/uploads/:id/parts/:partNumber/presign` | Empty body, one-based part number | `200 { url, method, partNumber, size, expiresIn }` |
| `POST /api/v1/uploads/:id/parts/:partNumber/complete` | `{ etag, size, sha256? }` | `204`. The acknowledgment is provisional until S3 confirms the part. |
| `POST /api/v1/uploads/:id/complete` | Empty body | `200 { fileId, versionId, versionNumber }`. Retrying a committed result returns the same IDs. |
| `DELETE /api/v1/uploads/:id` | Empty body | `204` after storage cleanup and reservation release. Repeating a successful abort returns `204`. |

Sizes are integer byte counts. New files may specify a nullable `parentId`. A `fileId` targets an existing live file and preserves its logical name and location. Omit the destination folder for this flow. The API checks known extension and MIME pairs and accepts unknown formats as generic binary. The optional `sha256` fields contain lowercase or uppercase hexadecimal SHA-256 digests. Part digests are client claims. The optional whole-file digest is recorded as the expected value for background verification.

Upload status includes `id`, `state`, `expectedSize`, `chunkSize`, `partCount`, `expiresAt`, `parts`, `uploadedBytes`, and a completion `result` that is null until publication. Each verified part includes `partNumber`, `etag`, and `size`. Use a default status request to resume a file. During `initializing`, retry the original init request. During `completing`, retry completion. Expired sessions cannot sign or acknowledge new parts. An empty file has zero parts and goes directly from initialization to completion.

| Status | Upload error | Meaning |
| --- | --- | --- |
| 400 | `UPLOAD_TYPE_MISMATCH`, `INVALID_UPLOAD_PART` | The extension and MIME pair or the part bounds failed validation. |
| 404 | `NOT_FOUND` | The upload or target is unavailable to the current owner. |
| 409 | `QUOTA_EXCEEDED`, `UPLOAD_REQUEST_CONFLICT` | Insufficient byte quota or a request UUID was reused with different metadata. |
| 409 | `UPLOAD_BUSY` | Another request controls the session or the active upload limit is reached. |
| 409 | `UPLOAD_STATE_CONFLICT`, `UPLOAD_TARGET_UNAVAILABLE` | The state disallows this operation or the target needs to be restored. |
| 409 | `UPLOAD_PARTS_INCOMPLETE` | Refresh the verified part list and transfer the missing or changed parts. |
| 410 | `UPLOAD_EXPIRED` | The session deadline passed. |
| 413 | `UPLOAD_TOO_LARGE` | The file exceeds the configured limit. |
| 429 | `RATE_LIMITED` | The owner reached the upload initialization limit. |
| 503 | `UPLOAD_STORAGE_ERROR` | The API could not confirm the storage operation. Retry the current action. |

### Resume walkthrough

Run the login step of the authentication walkthrough and keep its cookie jar. The example uses `curl` and `jq`. It creates an 8 MiB first part and a 1 MiB final part with the default chunk calculation.

```bash
cloudvault_api=http://localhost:3001/api/v1/uploads
cloudvault_origin='Origin: http://localhost:3000'
cloudvault_parts=$(mktemp -d)
dd if=/dev/zero of="$cloudvault_parts/first" bs=1048576 count=8 status=none
dd if=/dev/zero of="$cloudvault_parts/second" bs=1048576 count=1 status=none

cloudvault_init=$(jq -n --arg requestId "$(bun -e 'console.log(crypto.randomUUID())')" \
  '{requestId:$requestId,name:"example.bin",size:9437184,mimeType:"application/octet-stream"}')
cloudvault_upload=$(curl -fsS -b "$cloudvault_cookie_jar" -H "$cloudvault_origin" \
  -H 'Content-Type: application/json' -d "$cloudvault_init" "$cloudvault_api/init" | jq -r .id)

cloudvault_url=$(curl -fsS -X POST -b "$cloudvault_cookie_jar" -H "$cloudvault_origin" \
  "$cloudvault_api/$cloudvault_upload/parts/1/presign" | jq -r .url)
curl -fsS -X PUT --upload-file "$cloudvault_parts/first" "$cloudvault_url"

# A fresh status request observes part 1 even though the client omitted the acknowledgment.
curl -fsS -b "$cloudvault_cookie_jar" "$cloudvault_api/$cloudvault_upload/status" | jq .parts

cloudvault_url=$(curl -fsS -X POST -b "$cloudvault_cookie_jar" -H "$cloudvault_origin" \
  "$cloudvault_api/$cloudvault_upload/parts/2/presign" | jq -r .url)
curl -fsS -X PUT -D "$cloudvault_parts/headers" --upload-file "$cloudvault_parts/second" "$cloudvault_url"
cloudvault_etag=$(awk 'tolower($1) == "etag:" {sub(/\r$/, "", $2); print $2}' "$cloudvault_parts/headers")
jq -n --arg etag "$cloudvault_etag" '{etag:$etag,size:1048576}' | \
  curl -fsS -b "$cloudvault_cookie_jar" -H "$cloudvault_origin" -H 'Content-Type: application/json' \
  --data-binary @- "$cloudvault_api/$cloudvault_upload/parts/2/complete"
curl -fsS -X POST -b "$cloudvault_cookie_jar" -H "$cloudvault_origin" "$cloudvault_api/$cloudvault_upload/complete"
```

## File versions and reads

The endpoints below require the file owner’s session and an accessible file. State-changing requests require an allowed origin. Supply `versionId` to access a historical version of that file. Omitting it selects the current version.

| Method and route | Request | Success |
| --- | --- | --- |
| `GET /api/v1/files/:fileId/versions` | `limit` from 1–100 and optional `before` version number | `200 { items, nextBefore, currentVersionId, currentBytes, historyBytes }` |
| `GET /api/v1/files/:fileId/download` | Optional `versionId` | `200 { url, expiresIn, headers, name, version }` with an attachment URL |
| `GET /api/v1/files/:fileId/preview` | Optional `versionId` | `200 { name, version, kind, access, thumbnail, truncated }` |
| `POST /api/v1/files/:fileId/versions/:versionId/restore` | `{ requestId }` using a client-generated UUID | `200 { state: "completed", restoreId, result }`, or `202 { state: "copying", restoreId, completedParts, totalParts }` for a partial copy batch |
| `DELETE /api/v1/files/:fileId/restores/:restoreId` | No body | `204` after abandoning an unpublished restore and releasing quota |
| `DELETE /api/v1/files/:fileId/versions/:versionId` | Historical version UUID | `204` when the object purge finishes, or `202 { status: "purge_pending" }` after logical deletion with cleanup pending |

Version history is descending by version number. Pass `nextBefore` back as `before` to obtain the next page. The current and historical byte totals are decimal strings for the full file, independent of the page. Each version includes its number, flags, size, MIME type, ETag, uploader, change note, creation time, checksum claim and measured SHA-256 when available, and processing status. A restored version includes `restoredFromVersionId`.

A preview of text, Markdown, JSON, XML, or HTML source uses `text/plain`. Large text previews sign the first 256 KiB and return the required `Range` header in `access.headers`. Render text as text in the browser. Images use passive raster types and can include a separate thumbnail URL when a thumbnail exists. PDFs and supported media receive inline URLs. Audio and video can request byte ranges. For unsupported types `kind` is `unsupported` and `access` is null. The download route always uses an attachment with a sanitized filename.

A restore copies the selected bytes into a new version, billed at its full size. Repeat the same restore request UUID after a timeout or `202` response. The previous current version and original source remain downloadable. The result uses the same `{ fileId, versionId, versionNumber }` shape as an upload.

| Status | Version or restore error | Meaning |
| --- | --- | --- |
| 404 | `NOT_FOUND` | The file, version, or restore is unavailable for this owner. |
| 409 | `VERSION_CURRENT` | Choose a historical version for this action. |
| 409 | `VERSION_IN_USE` | An active restore pins the requested source version. |
| 409 | `QUOTA_EXCEEDED`, `UPLOAD_REQUEST_CONFLICT`, `UPLOAD_BUSY`, `UPLOAD_STATE_CONFLICT`, `UPLOAD_TARGET_UNAVAILABLE` | The reservation, duplicate request, in-flight operation, or target requires attention. |
| 410 | `UPLOAD_EXPIRED` | The restore deadline passed before the object was copied. |
| 503 | `VERSION_STORAGE_ERROR`, `UPLOAD_STORAGE_ERROR` | Link signing or the provider copy could not be confirmed. Retry the request. |

Read URLs are short-lived credentials. A URL that has already been issued can be used until it expires or the corresponding object is purged.
