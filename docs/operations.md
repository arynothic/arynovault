# Operations

## Local Compose stack

| Service | Host address | Persistence and readiness |
| --- | --- | --- |
| `postgres` | `127.0.0.1:5432` | `postgres-data`, TCP `pg_isready` |
| `redis` | `127.0.0.1:6379` | `redis-data`, AOF, `PING`, no-eviction policy |
| `minio` | `127.0.0.1:9000` API, `127.0.0.1:9001` console | `minio-data`, S3 readiness endpoint |
| `minio-init` | One-shot service | Waits for MinIO and creates the private bucket idempotently |
| `migrate` | One-shot service | Waits for PostgreSQL and applies checksummed migrations |
| `api` | `127.0.0.1:3001` | Waits for both one-shot jobs and Redis. `/ready` checks PostgreSQL and Redis. |
| `worker` | Internal process | Waits for both one-shot jobs and Redis. Its probe checks the process ID recorded after the consumers connect. |
| `web` | `127.0.0.1:3000` | Waits for API readiness and serves the standalone build. Its probe requests `/sign-in`. |

Compose publishes development ports on loopback. Inside the project network, use service names and container ports, such as `postgres:5432`, `redis:6379`, and `minio:9000`. The MinIO images build the server and client from pinned community source releases. The first build downloads Go modules. [MinIO server release](https://github.com/minio/minio/releases/tag/RELEASE.2025-10-15T17-29-55Z) · [MinIO client release](https://github.com/minio/mc/releases/tag/RELEASE.2025-08-13T08-35-41Z)

Copy [.env.example](../.env.example) to `.env` and set `POSTGRES_PASSWORD` and `MINIO_ROOT_PASSWORD`. MinIO requires at least eight characters. The backend entrypoint builds the internal PostgreSQL URL from the configured credentials. Compose supplies the internal Redis and MinIO addresses and the web's internal API origin. Keep `WEB_ORIGIN` and `S3_PUBLIC_ENDPOINT` aligned with the URLs opened by the browser.

```sh
docker compose up -d --build --wait
docker compose ps -a
```

Open [CloudVault](http://localhost:3000) and create an account. Compose publishes development ports on loopback. `docker compose down` stops the application and retains the named data volumes. Inspect startup failures with `docker compose logs migrate minio-init api worker web`. [Compose dependency conditions](https://docs.docker.com/compose/how-tos/startup-order)

### Host development and demo seed

For host-side commands, set `DATABASE_URL` to `postgres://cloudvault:<url-encoded-password>@127.0.0.1:5432/cloudvault`. Match the database, account, and published port. Set `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` to your MinIO root credentials and keep both S3 endpoints on the published MinIO host. Set `DEMO_PASSWORD` to a local password of at least 12 characters if you want to seed the `demo@example.test` account.

For hot reload, run the infrastructure only and start the app processes from the host in separate terminals.

```sh
bun install --frozen-lockfile
docker compose up -d --build --wait postgres redis minio
docker compose run --rm --build --no-deps minio-init
bun run db:migrate
```

Run `bun run dev:api`, `bun run dev:worker`, and `bun run dev:web` in separate terminals. Run `bun run db:seed` from the host after migration if you configured the demo password. For an existing Compose stack, stop `api`, `worker`, and `web` before starting the host processes on the same ports.

## Authentication runtime

Run `bun run dev:api` from the repository root after applying the database migrations and starting Redis. The API binds to `127.0.0.1:3001` by default. Check `/health` for liveness and `/ready` for PostgreSQL and Redis availability. `bun run build:api` emits `apps/api/dist/server.js` for Bun with workspace dependencies installed. Run it with `bun apps/api/dist/server.js`.

Serve the production UI and API through the same HTTPS ingress. Set `NODE_ENV=production` for Secure host-only session cookies. When using a reverse proxy, set `API_TRUSTED_PROXIES` to the ingress addresses or CIDRs and restrict direct access to the backend. The API treats the connection address as the client address by default. Set `API_ALLOWED_ORIGINS` only when overriding the `WEB_ORIGIN` default, and include every trusted browser origin.

## Web runtime

Run `bun run dev:web` from the repository root with the API running. Open [localhost on port 3000](http://localhost:3000) so browser requests use the origin in `.env.example`. Set `WEB_API_ORIGIN` to an HTTP or HTTPS origin reachable from the web process. It defaults to `http://127.0.0.1:3001`.

Build with `bun run build:web`, or use `bun run build:web --webpack` if the environment restricts Turbopack’s local worker connections. The web image copies the traced standalone tree and `.next/static`. To run the same output on the host from the repository root, copy the static assets and start the generated entrypoint. [Next.js standalone output](https://nextjs.org/docs/app/api-reference/config/next-config-js/output)

```sh
cp -R apps/web/.next/static apps/web/.next/standalone/apps/web/.next/
HOSTNAME=127.0.0.1 PORT=3000 WEB_API_ORIGIN=http://127.0.0.1:3001 node apps/web/.next/standalone/apps/web/server.js
```

The dashboard reads private data on the server and browsers use relative `/api/v1/` paths. Route `/api/v1/` to Fastify at production ingress to preserve request IPs. The local Next.js proxy forwards cookies and the browser origin. It omits client-supplied forwarding headers, and the API rate-limits by the connection address unless it receives trusted ingress headers. [Next.js Route Handlers](https://nextjs.org/docs/app/guides/backend-for-frontend)

Auth counters use fixed windows with a first-attempt expiry. Registration and login limit attempts per connection address. Login also limits by address and normalized email. Redis creates or expires counters atomically, and the API returns `Retry-After` on rejection. A session has an absolute Redis TTL, and current-user requests leave that TTL intact. [Redis rate limit pattern](https://redis.io/docs/latest/commands/incr/#pattern-rate-limiter) · [Cookie configuration](https://developer.mozilla.org/en-US/docs/Web/Security/Practical_implementation_guides/Cookies)

## Bucket and CORS

The local MinIO server uses `WEB_ORIGIN` as its CORS origin allowlist. Its CORS handler permits multipart `PUT` preflight requests and exposes `ETag` to the browser. Use the exact browser origin, including scheme and port. The init job creates `S3_BUCKET` and sets anonymous access to none. [MinIO CORS handler](https://raw.githubusercontent.com/minio/minio/RELEASE.2025-10-15T17-29-55Z/cmd/api-router.go)

The app can use an internal S3 endpoint for control operations and a separate public origin for browser signing. For an API container, set `S3_ENDPOINT=http://minio:9000` and `S3_PUBLIC_ENDPOINT=http://localhost:9000`. Use the actual Docker-published port in the browser origin. The signing client includes that browser host in the signature.

Text previews use direct `GET` requests and may send a signed single-byte-range header. Expose `ETag` on multipart PUT responses and permit `Range` on browser reads. Serve storage on an origin distinct from the app. [S3 CORS elements](https://docs.aws.amazon.com/AmazonS3/latest/userguide/ManageCorsUsing.html)

### AWS S3

Provision a private bucket with Block Public Access enabled and grant the application's workload role only the bucket and object actions it needs. In the deployed API and worker environment, set `S3_BUCKET` and `AWS_REGION`, clear both S3 endpoint overrides, and set `S3_FORCE_PATH_STYLE=false`. Use the AWS SDK credential chain with the deployed workload identity. Build the backend image target independently of the local Compose MinIO settings, and supply real `DATABASE_URL` and `REDIS_URL` values at runtime. Run the migration entrypoint before launching API and worker replicas.

Apply a bucket CORS rule with the real application origin and the headers used by the browser transfer client. [AWS S3 CORS configuration](https://docs.aws.amazon.com/AmazonS3/latest/userguide/enabling-cors-examples.html)

```json
[
  {
    "AllowedOrigins": ["https://drive.example.com"],
    "AllowedMethods": ["GET", "HEAD", "PUT"],
    "AllowedHeaders": ["content-type", "range", "x-amz-*"],
    "ExposeHeaders": ["ETag", "Accept-Ranges", "Content-Range"],
    "MaxAgeSeconds": 300
  }
]
```

## Environment reference

| Variable | Purpose |
| --- | --- |
| `WEB_ORIGIN` | Browser origin used for local MinIO CORS. Defaults to `http://localhost:3000`. |
| `WEB_PORT` | Host port for the Compose dashboard. Defaults to `3000`. Update `WEB_ORIGIN` when changing this port. |
| `WEB_API_ORIGIN` | Server-only API origin requested by Next.js. Defaults to `http://127.0.0.1:3001`. |
| `NODE_ENV` | `production` enables HTTPS-only origins, Secure cookies, and HSTS. Defaults to `development`. |
| `API_HOST`, `API_PORT` | API bind address and port. Defaults are `127.0.0.1` and `3001`. |
| `API_LOG_LEVEL` | JSON log level. Defaults to `info`. |
| `API_ALLOWED_ORIGINS`, `API_TRUSTED_PROXIES` | Optional comma-separated browser origins and trusted proxy IPs or CIDRs. The default origin is `WEB_ORIGIN` with no proxy trust. |
| `AUTH_SESSION_TTL_SECONDS` | Absolute session lifetime and cookie age. Defaults to 28,800 seconds. |
| `AUTH_RATE_WINDOW_SECONDS` | Fixed window for auth failures and successes. Defaults to 60 seconds. |
| `AUTH_LOGIN_IP_LIMIT`, `AUTH_LOGIN_EMAIL_LIMIT` | Login attempts per connection address and per address plus normalized email. Defaults are 20 and 5. |
| `AUTH_REGISTER_IP_LIMIT` | Registration attempts per address. Defaults to 5. |
| `AUTH_MAX_PASSWORD_OPERATIONS` | Concurrent Argon2id operations per API process across authentication and password-protected links. Defaults to 4. |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Initialize the Compose database. The first two default to `cloudvault`. Provide the password locally. |
| `POSTGRES_PORT`, `DATABASE_URL` | Host binding and database connection for migrations and checks. The default port is `5432`. |
| `REDIS_PORT`, `REDIS_URL` | Host binding and Redis connection. The default port is `6379`. |
| `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` | Local server and bucket-init credentials. The default user is `cloudvault-local`. Provide the password locally. |
| `MINIO_PORT`, `MINIO_CONSOLE_PORT` | Host ports for MinIO's API and console. Defaults are `9000` and `9001`. |
| `S3_BUCKET`, `AWS_REGION` | Bucket name and region. Compose defaults to `cloudvault` and `us-east-1`. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | SDK credentials for local MinIO. Deployed AWS environments can leave them unset and use a workload role. |
| `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT` | Optional SDK origin and optional distinct browser origin. |
| `S3_FORCE_PATH_STYLE` | Boolean override. Defaults to true with a custom endpoint or false with AWS regional endpoints. |
| `DEFAULT_STORAGE_QUOTA_BYTES` | Initial quota in bytes, used by registration and the demo seed. Defaults to 1 GiB. |
| `UPLOAD_MAX_FILE_BYTES` | Enforced upload size ceiling. The template sets 1 GiB. |
| `UPLOAD_TTL_SECONDS`, `UPLOAD_PRESIGN_SECONDS`, `UPLOAD_MAX_ACTIVE`, `UPLOAD_INIT_LIMIT` | See [multipart upload operations](#multipart-upload-operations). |
| `VERSION_READ_URL_SECONDS` | Maximum signed read URL lifetime for version and share reads. Defaults to 60 seconds with a 300-second maximum. |
| `WORKER_CONCURRENCY` | Parallel file-processing jobs per worker process. Defaults to 2. Range 1–8. |
| `WORKER_BATCH_SIZE` | Candidates per cleanup batch and owners per reconciliation page. Defaults to 40. Range 1–200. |
| `WORKER_READY_FILE` | Optional path for the worker readiness PID file. Compose uses `/tmp/cloudvault-worker-ready`. |
| `TRASH_RETENTION_DAYS` | Age in days before a trashed item or subtree is eligible for automatic purge. Defaults to 30. Range 1–3650. |
| `VERSION_PRUNE_DAYS` | Minimum age in days for historical-version pruning. Defaults to 0, which disables the schedule. Range 0–3650. |
| `VERSION_KEEP_LATEST` | Number of newest versions retained by pruning, including the current version. Defaults to 5. Range 1–1000. |
| `VERSION_PRUNE_DRY_RUN` | `true` reports eligible versions without deleting them. Defaults to `true`. Set `VERSION_PRUNE_DAYS` above zero to enable the schedule. |
| `DEMO_PASSWORD` | Local seed password, required only when running the seed. |

## Testing and troubleshooting

```sh
docker compose config --quiet
bun run check
bun run test:integration
bun run test:e2e
```

The integration command exercises migrations, auth, concurrent folder moves, signed MinIO requests, interrupted uploads, version restores, sharing, and competing quota reservations. It also checks worker retries and schedules in Redis, checksum verification, thumbnail generation, pruning, and garbage collection. Start and initialize Compose first. The suite creates isolated database schemas, object keys, and Redis test queues and cleans them up when it finishes.

The stack smoke scenario starts at `WEB_ORIGIN` and traverses the published web, API, and S3 endpoints. It creates a disposable account, sends an unacknowledged part of a 21 MiB upload, reconciles storage, resumes, and checks idempotent completion. It publishes a second version, restores the first as the third, and matches the SHA-256 digest of each download. It verifies the worker's measured checksum and WebP, then redeems and revokes a preview-only link. Cleanup deletes its files and ends its session. The generated account remains in the local database. [Smoke scenario](../tests/e2e/stack.ts)

The GitHub Actions workflow runs two jobs on pull requests, pushes to `main`, and manual dispatch. **Checks and builds** runs lint, type checks, unit tests, and production builds. **Compose integration and smoke tests** generates disposable local credentials, starts the complete stack, runs both infrastructure suites, and tears down the runner's test volumes. The generated environment supplies `S3_BUCKET` to both the MinIO init job and the tests running on the host. The workflow validates the host storage configuration before building images and shows service logs on failure. The workflow pins actions to commit SHAs and uses read-only repository permissions. [Workflow](../.github/workflows/ci.yml) · [GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use)

- **Database connection refused.** Check `docker compose ps postgres`, then compare the URL's host and port with the service binding.
- **Database authentication failed.** The PostgreSQL image applies initialization variables to a fresh data directory. Use the credentials that initialized the existing volume.
- **Bucket does not exist.** Run `docker compose run --rm --build --no-deps minio-init` after MinIO is healthy.
- **CORS preflight fails.** Match `WEB_ORIGIN` to the browser's exact origin and recreate MinIO after changing it.
- **A signature fails when opened in the browser.** Verify `S3_PUBLIC_ENDPOINT`, the host port, and that the request keeps the signed host and path.

## Multipart upload operations

`UPLOAD_MAX_FILE_BYTES` defaults to 1 GiB and is capped at 5 TiB for S3-compatible deployments. `UPLOAD_TTL_SECONDS` defaults to 86,400 seconds. `UPLOAD_PRESIGN_SECONDS` defaults to 300 seconds and a URL expires no later than the session. `UPLOAD_MAX_ACTIVE` defaults to 32 live reservations per billed owner. `UPLOAD_INIT_LIMIT` defaults to 30 initialization requests per signed-in actor per minute. Apply the upload migration before starting the API.

The storage identity needs bucket-level multipart listing and object-level create, complete, list-parts, abort, read metadata, and delete access for CloudVault’s object prefix. AWS uses `s3:ListBucketMultipartUploads` for recovery by key and `s3:ListMultipartUploadParts` for part enumeration. Allow the service to distinguish an absent object from a denied metadata request. AWS returns 404 for a missing object when the identity has `s3:ListBucket`. Conditional writes protect existing objects on the same key. If bucket versioning is enabled, grant `s3:DeleteObjectVersion` for unpublished object cleanup. [AWS multipart permissions](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuAndPermissions.html) · [HEAD response behavior](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadObject.html)

Presigned parts bind `Content-Length`. Clients send a Blob of the returned size and let the browser generate the header. The CORS configuration exposes `ETag`. A browser receives a direct part URL, while the API uses its internal origin for enumeration, completion, and cancellation. Store the SDK connection to PostgreSQL directly or use session pooling. Session advisory locks require a pinned PostgreSQL backend.

A repeated init with the same UUID can adopt a multipart upload created before a connection failure. If a completion times out, retry the same session ID. An object that already exists is verified by metadata and size before publishing its version. If cleanup fails, the reservation is retained while the session is aborting. Retrying DELETE completes the cleanup. Use the provider’s incomplete-multipart lifecycle rule as a storage-side safeguard. Run `bun run uploads:reap` for a manual batch of up to 20 expired uploads. The worker schedules the same reaper routine for uploads and restores. [AWS incomplete upload lifecycle](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpu-abort-incomplete-mpu-lifecycle-config.html)

### Browser recovery

Keep browser storage enabled for the app origin. After a pause or reload, select the original local file under **Uploads**. Files queued before a refresh also need to be selected again. Use **Cancel upload** to release a reservation through the API. The worker reaper releases expired reservations when the browser cannot complete cancellation.

## Version operations

Apply the version migration before deploying the API. Version restores require source read permission and write access to the new object key. Large copies also require the multipart permissions listed above. Copies are server-side, and the API sees only metadata. Keep the browser-facing S3 origin available for direct downloads and byte-range reads. Use a separate HTTPS storage origin for production previews. The browser can use the text-preview range supplied in the preview response. [AWS S3 copy operations](https://docs.aws.amazon.com/AmazonS3/latest/userguide/copy-object.html) · [AWS S3 GET ranges](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html)

The Next.js development proxy allows up to 135 seconds for a restore batch. Set production proxy timeouts to accommodate provider-side copy batches. The browser uses the same request UUID when retrying a restore.

Run `bun run versions:maintain` to retry pending historical object cleanup and expire abandoned restore reservations. The command reports failed record IDs for later retry. The API attempts the provider purge during historical version deletion and returns the pending status if that attempt fails.

## Sharing operations

Share addresses use `/share#<token>`. Copy the address when you create the link. The web app sends the fragment credential in the redemption JSON body. Private recipients must sign in to an account that already has a grant on the shared item.

Run `bun run db:migrate` before deploying the Phase 6 API. The migration backfills upload actors and moves owner favorites into a per-user table. Stop older API processes before applying it because they read the former `starred_at` column. The bucket stays private for both public and private links. Public links redeem through the API, which signs only the scoped read for the requested object or derivative.

The Redis limiter uses a 60-second window. The caps are 30 exact-email lookups, 20 link creations, 60 share listings, and 60 link revocations per actor. Redemption allows 60 requests per connection IP and 8 password attempts per IP and token. Set `API_TRUSTED_PROXIES` to your ingress addresses when forwarding client IPs. A revoked link is unavailable on its next redemption. Previously issued storage URLs expire within `VERSION_READ_URL_SECONDS` and any earlier share deadline. [AWS presigned URL lifetime](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)

## Worker operations

After applying migrations and initializing the bucket, run the worker alongside `bun run dev:api` using the same `.env`.

```sh
bun run dev:worker
bun run build:worker
```

For a built deployment run `bun apps/worker/dist/server.js` with workspace dependencies installed. Worker replicas use the same queues, prefix, storage, retention policy, and Redis settings. Each replica handles `WORKER_CONCURRENCY` file jobs and up to two maintenance jobs concurrently. BullMQ upserts one scheduler per name across replicas. Redis uses `noeviction` and append-only persistence in Compose. To scale, add replicas with matching settings and account for PostgreSQL connections, S3 read throughput, and native image memory per process. [BullMQ job schedulers](https://docs.bullmq.io/guide/job-schedulers/)

```sh
docker compose up -d --scale worker=2 --wait
```

| Queue job | Schedule or trigger | Effect |
| --- | --- | --- |
| `outbox-dispatch` | Every 3 seconds | Publish pending version work and replay stranded dispatches. |
| `metadata-extraction` | Published version | Stream an ETag-bound read, verify byte count and SHA-256, and extract bounded metadata. |
| `thumbnail-generation` | Verified JPEG, PNG, WebP, or GIF up to 12 MiB | Decode one frame under a 16-megapixel limit and store an oriented WebP up to 512×512. |
| `stale-upload-reaper` | Every minute | Abort expired uploads and restores and release their reservations. |
| `trash-garbage-collector` | Every 5 minutes | Purge eligible Trash subtrees and process pending unreferenced object records. |
| `quota-reconciliation` | Hourly | Repair exact counters from retained versions and active reservations. Report over-quota totals for investigation. |
| `version-pruning` | Hourly when enabled | Report or prune eligible historical versions while preserving recent versions and restore pins. |

Jobs retry up to five attempts with exponential backoff starting at two seconds. BullMQ retains up to 5,000 completed jobs per queue for one day and 5,000 failed jobs per queue for seven days. An authenticated `GET /api/v1/jobs/stats` reports aggregates. Inspect worker JSON logs for the job name, ID, version ID, attempt, and outcome. Inspect retained failed jobs via BullMQ or the Redis sorted set at `cloudvault:jobs:<queue>:failed`. Some schedules can run later than specified under worker load. [BullMQ scheduling behavior](https://docs.bullmq.io/guide/job-schedulers/)

The worker's storage identity needs payload reads, multipart inspection and abort, and derivative writes. Cleanup requires HEAD and DELETE on both payload and derivative key prefixes. For versioned buckets, allow deletion by the returned provider version ID. Thumbnail bytes use a bounded input and pixel cap, and generic processing only retains a small prefix while hashing. PDF and media metadata cover recognizable headers. The worker generates image thumbnails and serves supported audio or video through the original range-readable versions. [Sharp input options](https://sharp.pixelplumbing.com/api-constructor/) · [S3 object deletion behavior](https://docs.aws.amazon.com/AmazonS3/latest/API/API_DeleteObject.html)
