# syntax=docker/dockerfile:1
FROM oven/bun:1.5.0 AS bun

FROM bun AS backend
WORKDIR /srv/cloudvault
COPY package.json bun.lock ./
COPY apps/api apps/api
COPY apps/worker apps/worker
COPY apps/web/package.json apps/web/package.json
COPY packages packages
RUN bun install --frozen-lockfile --production --filter '@cloudvault/api' --filter '@cloudvault/worker'
COPY docker/backend-entrypoint.sh /usr/local/bin/cloudvault-backend
USER bun
EXPOSE 3001
ENTRYPOINT ["/bin/sh", "/usr/local/bin/cloudvault-backend"]
CMD ["bun", "apps/api/src/server.ts"]

FROM node:24-bookworm-slim AS web-build
WORKDIR /srv/cloudvault
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock tsconfig.base.json ./
COPY apps apps
COPY packages packages
ENV NEXT_TELEMETRY_DISABLED=1
RUN bun install --frozen-lockfile && bun run build:web --webpack

FROM node:24-bookworm-slim AS web
WORKDIR /srv/cloudvault
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=web-build --chown=node:node /srv/cloudvault/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /srv/cloudvault/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
