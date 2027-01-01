# syntax=docker/dockerfile:1
# Resolve both version tags to immutable RepoDigests in the release workflow.
ARG NODE_IMAGE=node:24.24.0-bookworm-slim
ARG POSTGRES_IMAGE=postgres:16.14-bookworm
ARG POSTGRES_MAJOR=16

FROM ${POSTGRES_IMAGE} AS postgres-client
ARG POSTGRES_MAJOR
RUN set -eu; \
    case "$POSTGRES_MAJOR" in 16|18) ;; *) exit 64 ;; esac; \
    mkdir -p /bonni-pg-client/bin /bonni-pg-client/lib /bonni-pg-client/licenses; \
    for binary in pg_dump pg_restore psql; do \
      cp "/usr/lib/postgresql/$POSTGRES_MAJOR/bin/$binary" /bonni-pg-client/bin/; \
      ldd "/usr/lib/postgresql/$POSTGRES_MAJOR/bin/$binary" | awk '/=> \/[^ ]+/ { print $3 }' >> /tmp/bonni-pg-libraries; \
    done; \
    sort -u /tmp/bonni-pg-libraries | while read -r library; do cp -L "$library" /bonni-pg-client/lib/; done; \
    cp "/usr/share/doc/postgresql-client-$POSTGRES_MAJOR/copyright" "/bonni-pg-client/licenses/postgresql-client-$POSTGRES_MAJOR"; \
    cp /usr/share/doc/libpq5/copyright /bonni-pg-client/licenses/libpq5; \
    printf '%s\n' "$POSTGRES_MAJOR" > /bonni-pg-client/MAJOR

FROM ${NODE_IMAGE} AS bubblewrap-build
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev meson ninja-build libcap-dev pkg-config \
    && rm -rf /var/lib/apt/lists/*
COPY vendor/bubblewrap /source
RUN cd /source && echo '3f66d9e3f85396f6d7d7fbd2859f277e4fd3a9303341bfe2ff325251bda65fd4  bubblewrap-0.12.0.git.tar.gz' | sha256sum -c - \
    && tar -xzf bubblewrap-0.12.0.git.tar.gz \
    && { meson setup /build/bwrap bubblewrap-0.12.0 --prefix=/usr -Dman=disabled -Dtests=false \
      -Dselinux=disabled -Dbash_completion=disabled -Dzsh_completion=disabled \
      || { bubblewrap_meson_status=$?; cat /build/bwrap/meson-logs/meson-log.txt >&2; exit "$bubblewrap_meson_status"; }; } \
    && meson compile -C /build/bwrap \
    && /build/bwrap/bwrap --version | grep -Fx 'bubblewrap 0.12.0'

FROM ${NODE_IMAGE} AS runtime-base
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl libstdc++6 smbclient util-linux libc-bin libcap2 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=postgres-client /bonni-pg-client /opt/bonni/pg-client
COPY --from=bubblewrap-build --chmod=0755 /build/bwrap/bwrap /usr/bin/bwrap
COPY vendor/bubblewrap/COPYING /usr/share/doc/bonni-bubblewrap/COPYING
COPY vendor/bubblewrap/SOURCE.json /usr/share/doc/bonni-bubblewrap/SOURCE.json
RUN set -eu; \
    for binary in pg_dump pg_restore psql; do \
      printf '#!/bin/sh\nLD_LIBRARY_PATH=/opt/bonni/pg-client/lib exec /opt/bonni/pg-client/bin/%s "$@"\n' "$binary" > "/usr/local/bin/$binary"; \
      chmod 0755 "/usr/local/bin/$binary"; \
    done; \
    pg_dump --version; \
    install -d -o 1000 -g 1000 /var/lib/bonni \
      /var/lib/bonni/product /var/lib/bonni/runtime /var/lib/bonni/logs \
      /var/lib/bonni/install /var/lib/bonni/licenses; \
    install -d -o 1000 -g 1000 /opt/bonni/core/modules; \
    install -d -o 1000 -g 1000 -m 0700 /run/bonni-module-images; \
    test "$(stat -c %u:%g:%a /usr/bin/bwrap)" = 0:0:755; \
    for binary in unshare prlimit ldd; do command -v "$binary"; done

FROM runtime-base AS build
ARG BONNI_CORE_VERSION=0.1.24
ARG BONNI_BUILD_NODE_OPTIONS=--max-old-space-size=2048
ENV NODE_OPTIONS=${BONNI_BUILD_NODE_OPTIONS} \
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/bonni/core
COPY package.json package-lock.json ./
COPY vendor ./vendor
COPY apps/api/package.json ./apps/api/package.json
COPY apps/backend/package.json ./apps/backend/package.json
COPY apps/frontend/package.json ./apps/frontend/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/http/package.json ./packages/http/package.json
COPY packages/sdk/package.json ./packages/sdk/package.json
RUN node -e 'const p=require("./package.json"); if(p.version!==process.argv[1])throw Error("BONNI_CONTAINER_VERSION_MISMATCH")' "$BONNI_CORE_VERSION" \
    && npm ci --ignore-scripts --no-audit --no-fund
COPY apps ./apps
COPY packages ./packages
COPY tools ./tools
COPY tests ./tests
COPY deploy/core-x/update ./deploy/core-x/update
COPY tsconfig.base.json tsconfig.tests.json ./
RUN npm run build
# The workspace lockfile owns the complete installed dependency inventory.
# Existing legal tooling accepts that inventory for each shipped component.
RUN node apps/backend/scripts/licenses/build-core-license-component.mjs \
      --package-root /opt/bonni/core \
      --output-root /opt/bonni/licenses/platform/bonni-core/${BONNI_CORE_VERSION}/backend \
      --component backend --version "$BONNI_CORE_VERSION" \
    && node apps/backend/scripts/licenses/build-core-license-component.mjs \
      --package-root /opt/bonni/core \
      --output-root /opt/bonni/licenses/platform/bonni-core/${BONNI_CORE_VERSION}/frontend \
      --component frontend --version "$BONNI_CORE_VERSION" \
    && node apps/backend/scripts/licenses/finalize-core-license-payload.mjs \
      --license-root /opt/bonni/licenses --version "$BONNI_CORE_VERSION" \
      --notice /opt/bonni/core/apps/backend/legal/BONNI_CORE_LICENSE_NOTICE.md

FROM runtime-base AS unsigned
ARG BONNI_CORE_VERSION=0.1.24
LABEL org.opencontainers.image.title="Bonni Core" \
      org.opencontainers.image.version="${BONNI_CORE_VERSION}" \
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
    SYSTEM_VERSION=${BONNI_CORE_VERSION} \
    LOCAL_AUTH_BIND=127.0.0.1 \
    LOCAL_AUTH_PORT=3111 \
    BONNI_PROGRAM_ROOT=/opt/bonni/core \
    BONNI_PROJECT_ROOT=/opt/bonni/core \
    BONNI_PRODUCT_ROOT=/var/lib/bonni/product \
    BONNI_STORAGE_ROOT=/var/lib/bonni/product/storage \
    BONNI_RUNTIME_STATE_ROOT=/var/lib/bonni/runtime \
    BONNI_LOG_ROOT=/var/lib/bonni/logs \
    BONNI_MODULE_PACKAGE_ROOT=/opt/bonni/core/modules \
    BONNI_MODULE_IMAGE_ROOT=/run/bonni-module-images \
    BONNI_RUN_INSTALL_ROOT=/var/lib/bonni/install \
    BONNI_LICENSE_ROOT=/var/lib/bonni/licenses \
    BONNI_CORE_LICENSE_SEED_ROOT=/opt/bonni/licenses \
    BONNI_CORE_IMAGE_VERSION=${BONNI_CORE_VERSION} \
    HOME=/tmp/bonni-home \
    XDG_CACHE_HOME=/tmp/bonni-cache
USER 1000:1000
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=5s --start-period=90s --retries=12 \
  CMD ["node", "apps/backend/scripts/deployment/core-x-container/health.mjs"]
ENTRYPOINT ["node", "apps/backend/scripts/deployment/core-x-container/entrypoint.mjs"]
CMD ["start"]
