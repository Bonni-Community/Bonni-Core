ARG BONNI_CORE_IMAGE
FROM docker:29.6.2-cli@sha256:be132a9f282288de4afaf63379dff75711fda0147c6b72a9df44e51841402144 AS dockercli
FROM ${BONNI_CORE_IMAGE}
ARG BONNI_CORE_IMAGE
USER root
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=dockercli /usr/local/libexec/docker/cli-plugins /usr/local/libexec/docker/cli-plugins
LABEL org.bonni.component="update-runner" org.bonni.core.base-image="${BONNI_CORE_IMAGE}"
ENTRYPOINT ["node","/opt/bonni/core/apps/backend/scripts/deployment/core-x-container/managed-update-entrypoint.mjs"]
CMD ["runner"]
