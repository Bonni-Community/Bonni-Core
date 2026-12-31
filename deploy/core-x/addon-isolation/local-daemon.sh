#!/usr/bin/env bash
# Source once before any host daemon operation. Explicit context wins over HOST.
if [[ -n "${DOCKER_CONTEXT:-}" ]]; then
  BONNI_DOCKER_ENDPOINT=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
elif [[ -n "${DOCKER_HOST:-}" ]]; then BONNI_DOCKER_ENDPOINT=$DOCKER_HOST
else
  BONNI_DOCKER_CONTEXT=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context show)
  BONNI_DOCKER_ENDPOINT=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context inspect "$BONNI_DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
fi
[[ "$BONNI_DOCKER_ENDPOINT" == unix:///* && "$BONNI_DOCKER_ENDPOINT" != *$'\r'* && "$BONNI_DOCKER_ENDPOINT" != *$'\n'* && -S "${BONNI_DOCKER_ENDPOINT#unix://}" ]] \
  || { echo 'BONNI_ADDON_LOCAL_UNIX_DAEMON_REQUIRED' >&2; return 1; }
readonly BONNI_DOCKER_ENDPOINT
docker() { env -u DOCKER_CONTEXT -u DOCKER_HOST docker --host "$BONNI_DOCKER_ENDPOINT" "$@"; }
