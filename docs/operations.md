# Operations

## Local Compose infrastructure

| Service | Host address | Persistence and readiness |
| --- | --- | --- |
| `postgres` | `127.0.0.1:5432` | `postgres-data`, TCP `pg_isready` |
| `redis` | `127.0.0.1:6379` | `redis-data`, AOF, `PING`, no-eviction policy |
| `minio` | `127.0.0.1:9000` API, `127.0.0.1:9001` console | `minio-data`, S3 readiness endpoint |
| `minio-init` | One-shot service | Waits for MinIO and creates the private bucket idempotently |

Compose publishes development ports on loopback. Inside the project network, use service names and container ports, such as `postgres:5432`, `redis:6379`, and `minio:9000`. The MinIO images build the server and client from pinned community source releases. The first build downloads Go modules. [MinIO server release](https://github.com/minio/minio/releases/tag/RELEASE.2025-10-15T17-29-55Z) · [MinIO client release](https://github.com/minio/mc/releases/tag/RELEASE.2025-08-13T08-35-41Z)

Copy [.env.example](../.env.example) to `.env` and set these local values before starting services.

- Choose a PostgreSQL password and set `DATABASE_URL` to `postgres://cloudvault:<url-encoded-password>@127.0.0.1:5432/cloudvault`. Match the configured database, user, and port.
- Choose a MinIO root password of at least 8 characters. For local storage tests, set `AWS_ACCESS_KEY_ID` to the MinIO root user and `AWS_SECRET_ACCESS_KEY` to the MinIO root password.
- Set `DEMO_PASSWORD` to a local password of at least 12 characters if you want demo metadata. Seeded login will be available with the authentication API in Phase 2.

```sh
bun install --frozen-lockfile
docker compose up -d --build --wait postgres redis minio
docker compose run --rm --build --no-deps minio-init
bun run db:migrate
bun run db:seed
```

Inspect running services with `docker compose ps`. Stop them with `docker compose down`, which retains the named data volumes.

## Bucket and CORS

The local MinIO server uses `WEB_ORIGIN` as its CORS origin allowlist. Its CORS handler permits multipart `PUT` preflight requests and exposes `ETag` to the browser. Use the exact browser origin, including scheme and port. The init job creates `S3_BUCKET` and sets anonymous access to none. [MinIO CORS handler](https://raw.githubusercontent.com/minio/minio/RELEASE.2025-10-15T17-29-55Z/cmd/api-router.go)

The app can use an internal S3 endpoint for control operations and a separate public origin for browser signing. For an API container, set `S3_ENDPOINT=http://minio:9000` and `S3_PUBLIC_ENDPOINT=http://localhost:9000`. Use the actual Docker-published port in the browser origin. The signing client includes that browser host in the signature.

### AWS S3

Provision a private bucket with Block Public Access enabled and grant the application's workload role only the bucket and object actions it needs. Set `S3_BUCKET` and `AWS_REGION`, clear both S3 endpoint overrides, and set `S3_FORCE_PATH_STYLE=false`. The AWS SDK uses its default credential chain. AWS credentials should come from the deployed workload identity.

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
| `API_PORT` | Planned host API port. Defaults to `3001`. |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Initialize the Compose database. The first two default to `cloudvault`. Provide the password locally. |
| `POSTGRES_PORT`, `DATABASE_URL` | Host binding and database connection for migrations and checks. The default port is `5432`. |
| `REDIS_PORT`, `REDIS_URL` | Host binding and Redis connection. The default port is `6379`. |
| `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` | Local server and bucket-init credentials. The default user is `cloudvault-local`. Provide the password locally. |
| `MINIO_PORT`, `MINIO_CONSOLE_PORT` | Host ports for MinIO's API and console. Defaults are `9000` and `9001`. |
| `S3_BUCKET`, `AWS_REGION` | Bucket name and region. Compose defaults to `cloudvault` and `us-east-1`. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | SDK credentials for local MinIO. Deployed AWS environments can leave them unset and use a workload role. |
| `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT` | Optional SDK origin and optional distinct browser origin. |
| `S3_FORCE_PATH_STYLE` | Boolean override. Defaults to true with a custom endpoint or false with AWS regional endpoints. |
| `DEFAULT_STORAGE_QUOTA_BYTES` | Initial quota in bytes, used by the demo seed. Defaults to 1 GiB. |
| `UPLOAD_MAX_FILE_BYTES` | Planned upload size ceiling. The template sets 1 GiB. |
| `DEMO_PASSWORD` | Local seed password, required only when running the seed. |

## Testing and troubleshooting

```sh
docker compose config --quiet
bun run check
bun run test:integration
```

The integration command exercises PostgreSQL migrations and constraints in a temporary schema, Redis primitives, and signed requests against the private MinIO bucket. Start and initialize Compose first. It creates isolated records and objects and removes them when the tests finish.

- **Database connection refused.** Check `docker compose ps postgres`, then compare the URL's host and port with the service binding.
- **Database authentication failed.** The PostgreSQL image applies initialization variables to a fresh data directory. Use the credentials that initialized the existing volume.
- **Bucket does not exist.** Run `docker compose run --rm --build --no-deps minio-init` after MinIO is healthy.
- **CORS preflight fails.** Match `WEB_ORIGIN` to the browser's exact origin and recreate MinIO after changing it.
- **A signature fails when opened in the browser.** Verify `S3_PUBLIC_ENDPOINT`, the host port, and that the request keeps the signed host and path.
