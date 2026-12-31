ARG BONNI_CORE_IMAGE
FROM ${BONNI_CORE_IMAGE} AS signedcore
FROM nginx:1.29.7-alpine-slim@sha256:0848ca84c476868cbeb6a5c2c009a98821b8540f96c44b1ba06820db50262e35
ARG BONNI_CORE_IMAGE
COPY --from=signedcore /opt/bonni/core/apps/backend/ops/runtime/nginx/default.conf.template /etc/nginx/templates/default.conf.template
LABEL org.bonni.component="runtime-proxy" org.bonni.core.base-image="${BONNI_CORE_IMAGE}"
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:8080/runtime-proxy/status || exit 1
