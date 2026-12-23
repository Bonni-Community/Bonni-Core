# syntax=docker/dockerfile:1
# Resolve both version tags to immutable RepoDigests in the release workflow.
ARG NODE_IMAGE=node:24.24.0-bookworm-slim
ARG POSTGRES_IMAGE=postgres:16.14-bookworm

FROM ${POSTGRES_IMAGE} AS postgres-client
RUN set -eu; \
    mkdir -p /bonni-pg-client/bin /bonni-pg-client/lib /bonni-pg-client/licenses; \
    for binary in pg_dump pg_restore psql; do \
      cp "/usr/lib/postgresql/16/bin/$binary" /bonni-pg-client/bin/; \
      ldd "/usr/lib/postgresql/16/bin/$binary" | awk '/=> \/[^ ]+/ { print $3 }' >> /tmp/bonni-pg-libraries; \
    done; \
    sort -u /tmp/bonni-pg-libraries | while read -r library; do cp -L "$library" /bonni-pg-client/lib/; done; \
    cp /usr/share/doc/postgresql-client-16/copyright /bonni-pg-client/licenses/postgresql-client-16; \
    cp /usr/share/doc/libpq5/copyright /bonni-pg-client/licenses/libpq5

FROM ${NODE_IMAGE} AS runtime-base
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl libstdc++6 smbclient \
    && rm -rf /var/lib/apt/lists/*
COPY --from=postgres-client /bonni-pg-client /opt/bonni/pg-client
RUN set -eu; \
    for binary in pg_dump pg_restore psql; do \
      printf '#!/bin/sh\nLD_LIBRARY_PATH=/opt/bonni/pg-client/lib exec /opt/bonni/pg-client/bin/%s "$@"\n' "$binary" > "/usr/local/bin/$binary"; \
      chmod 0755 "/usr/local/bin/$binary"; \
    done; \
    pg_dump --version; \
    install -d -o 1000 -g 1000 /var/lib/bonni \
      /var/lib/bonni/product /var/lib/bonni/runtime /var/lib/bonni/logs \
      /var/lib/bonni/install /var/lib/bonni/licenses; \
    install -d -o 1000 -g 1000 /opt/bonni/core/modules

FROM runtime-base AS build
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/bonni/core
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/backend/package.json ./apps/backend/package.json
COPY apps/frontend/package.json ./apps/frontend/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/http/package.json ./packages/http/package.json
COPY packages/sdk/package.json ./packages/sdk/package.json
RUN npm ci --no-audit --no-fund
COPY apps ./apps
COPY packages ./packages
COPY tools ./tools
COPY tests ./tests
COPY tsconfig.base.json tsconfig.tests.json ./
RUN npm run build
# The workspace lockfile owns the complete installed dependency inventory.
# Existing legal tooling accepts that inventory for each shipped component.
RUN node apps/backend/scripts/licenses/build-core-license-component.mjs \
      --package-root /opt/bonni/core \
      --output-root /opt/bonni/licenses/platform/bonni-core/0.1.23/backend \
      --component backend --version 0.1.23 \
    && node apps/backend/scripts/licenses/build-core-license-component.mjs \
      --package-root /opt/bonni/core \
      --output-root /opt/bonni/licenses/platform/bonni-core/0.1.23/frontend \
      --component frontend --version 0.1.23 \
    && node apps/backend/scripts/licenses/finalize-core-license-payload.mjs \
      --license-root /opt/bonni/licenses --version 0.1.23 \
      --notice /opt/bonni/core/apps/backend/legal/BONNI_CORE_LICENSE_NOTICE.md

FROM runtime-base AS unsigned
LABEL org.opencontainers.image.title="Bonni Core" \
      org.opencontainers.image.version="0.1.23" \
      org.opencontainers.image.description="Core x runtime; startup requires its existing release-key signature"
WORKDIR /opt/bonni/core
COPY --from=build /opt/bonni/core /opt/bonni/core
COPY --from=build /opt/bonni/licenses /opt/bonni/licenses
# Prepare only after the final protected tree has reached its runtime location.
# Nothing below changes protected bytes or their executable modes.
RUN node tools/core-integrity.ts prepare
ENV NODE_ENV=production \
    BONNI_X_HOST=127.0.0.1 \
    BONNI_X_PORT=3110 \
    PORT=3110 \
    SYSTEM_SERVER_BIND=127.0.0.1 \
    SYSTEM_VERSION=0.1.23 \
    LOCAL_AUTH_BIND=127.0.0.1 \
    LOCAL_AUTH_PORT=3111 \
    BONNI_PROGRAM_ROOT=/opt/bonni/core \
    BONNI_PROJECT_ROOT=/opt/bonni/core \
    BONNI_PRODUCT_ROOT=/var/lib/bonni/product \
    BONNI_STORAGE_ROOT=/var/lib/bonni/product/storage \
    BONNI_RUNTIME_STATE_ROOT=/var/lib/bonni/runtime \
    BONNI_LOG_ROOT=/var/lib/bonni/logs \
    BONNI_MODULE_PACKAGE_ROOT=/opt/bonni/core/modules \
    BONNI_RUN_INSTALL_ROOT=/var/lib/bonni/install \
    BONNI_LICENSE_ROOT=/var/lib/bonni/licenses \
    BONNI_CORE_LICENSE_SEED_ROOT=/opt/bonni/licenses \
    BONNI_CORE_IMAGE_VERSION=0.1.23 \
    HOME=/tmp/bonni-home \
    XDG_CACHE_HOME=/tmp/bonni-cache
USER 1000:1000
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=5s --start-period=90s --retries=12 \
  CMD ["node", "apps/backend/scripts/deployment/core-x-container/health.mjs"]
ENTRYPOINT ["node", "apps/backend/scripts/deployment/core-x-container/entrypoint.mjs"]
CMD ["start"]
