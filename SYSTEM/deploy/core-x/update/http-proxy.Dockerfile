ARG BONNI_CORE_IMAGE
FROM ${BONNI_CORE_IMAGE} AS signedcore
FROM nginx:1.29.7-alpine-slim@sha256:0848ca84c476868cbeb6a5c2c009a98821b8540f96c44b1ba06820db50262e35
ARG BONNI_CORE_IMAGE
COPY --from=signedcore /opt/bonni/core/deploy/core-x/update/loopback-nginx.conf /etc/nginx/nginx.conf
LABEL org.bonni.component="loopback-proxy" org.bonni.core.base-image="${BONNI_CORE_IMAGE}"
USER 101:101
ENTRYPOINT ["nginx","-g","daemon off;"]
EXPOSE 8080
