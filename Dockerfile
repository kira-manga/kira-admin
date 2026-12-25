# syntax=docker/dockerfile:1.7
FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS builder
RUN apk add --no-cache --upgrade 'busybox=1.37.0-r35' 'busybox-binsh=1.37.0-r35' 'libcrypto3=3.5.10-r0' 'libssl3=3.5.10-r0' 'ssl_client=1.37.0-r35' 'zlib=1.4-r0'

WORKDIR /workspace
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run verify

FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS runtime
# The standalone runtime invokes node directly; keep package managers only in the builder.
RUN apk add --no-cache --upgrade 'busybox=1.37.0-r35' 'busybox-binsh=1.37.0-r35' 'libcrypto3=3.5.10-r0' 'libssl3=3.5.10-r0' 'ssl_client=1.37.0-r35' 'zlib=1.4-r0' \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-v1.22.22 \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
ARG VERSION=unknown
ARG VCS_REF=unknown
ARG BUILD_DATE=unknown

LABEL org.opencontainers.image.title="Kira Source Admin Studio" \
      org.opencontainers.image.description="Private operator dashboard for Kira source catalogs" \
      org.opencontainers.image.source="https://github.com/kira-manga/kira-admin" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.created="${BUILD_DATE}"

ENV NODE_ENV=production \
    HOSTNAME=0.0.0.0 \
    PORT=8080 \
    NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=builder --chown=node:node /workspace/.next/standalone ./
COPY --from=builder --chown=node:node /workspace/.next/static ./.next/static
RUN mkdir -p .next/cache && chown -R node:node .next/cache
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
CMD ["node", "server.js"]
