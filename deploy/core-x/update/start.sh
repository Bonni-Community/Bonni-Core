#!/usr/bin/env bash
# Explicit fail-closed boot/restart after reconciling Root's durable journals.
set -euo pipefail
readonly MANAGED_INSTALLATION_ADMITTED=false
if [[ "$MANAGED_INSTALLATION_ADMITTED" != true ]]; then echo CORE_X_MANAGED_DOCKER_ACCEPTANCE_REQUIRED >&2; exit 78; fi
umask 077
readonly bundle=/opt/bonni-managed-core-x
readonly project=bonni-core-x-managed
[[ $# == 0 && "$EUID" == 0 && $(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P) == "$bundle" ]] || exit 2
[[ -d "$bundle" && ! -L "$bundle" && $(stat -c %u "$bundle") == 0 && $(stat -c %a "$bundle") == 700 ]] || exit 1
[[ -f "$bundle/release.env" && ! -L "$bundle/release.env" && $(stat -c %u "$bundle/release.env") == 0 && $((8#$(stat -c %a "$bundle/release.env") & 8#022)) == 0 ]] || exit 1
one(){ local key=$1; [[ $(grep -c "^$key=" "$bundle/release.env") == 1 ]] || return 1; sed -n "s/^$key=//p" "$bundle/release.env"; }
image=$(one BONNI_CORE_IMAGE); major=$(one BONNI_POSTGRES_MAJOR); abi=$(one BONNI_ADDON_APPARMOR_ABI)
[[ "$image" =~ ^sha256:[a-f0-9]{64}$ && ( "$major" == 16 || "$major" == 18 ) && ( "$abi" == 3 || "$abi" == 4 ) ]] || exit 1
if [[ -n "${DOCKER_CONTEXT:-}" ]]; then endpoint=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
elif [[ -n "${DOCKER_HOST:-}" ]]; then endpoint=$DOCKER_HOST
else context=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context show); endpoint=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context inspect "$context" --format '{{.Endpoints.docker.Host}}'); fi
[[ "$endpoint" == unix:///* && "$endpoint" != *$'\n'* && -S "${endpoint#unix://}" ]] || exit 1
docker_local(){ env -u DOCKER_CONTEXT -u DOCKER_HOST docker --host "$endpoint" "$@"; }
cli=/opt/bonni/core/deploy/core-x/update/profile-cli.mjs
verified_cli(){ docker_local run --rm -i --pull never --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --entrypoint node "$image" "$cli" "$1"; }
verified_cli release < "$bundle/release.env" > /dev/null
admission=$({ printf '{"profile":"core-x-managed/v1","hostProjectRoot":"%s","postgresMajor":%s,"existingResources":[],"config":' "$bundle" "$major"; cat "$bundle/compose.yaml"; printf '}'; } | verified_cli preflight)
[[ "$admission" == *'"canInstall":true'* && "$admission" == *'"readiness":"admitted"'* ]] || { echo MANAGED_SOURCE_ADMISSION_REJECTED >&2; exit 78; }
exec 9>"$bundle/.operation.lock"
flock -n 9 || { echo MANAGED_HOST_OPERATION_BUSY >&2; exit 1; }
DOCKER_HOST="$endpoint" DOCKER_CONTEXT= bash "$bundle/addon-isolation/host-policy.sh" check "$image" "$abi" > "$bundle/host-proof.json"
compose_sha=$(sha256sum "$bundle/compose.yaml" | cut -d' ' -f1)
compose(){ [[ $(sha256sum "$bundle/compose.yaml" | cut -d' ' -f1) == "$compose_sha" ]] || exit 1; docker_local compose --project-name "$project" --project-directory "$bundle" --env-file "$bundle/release.env" -f "$bundle/compose.yaml" "$@"; }
compose --profile runtime stop --timeout 30 runtime-proxy update-runner backend-active-http backend-emergency-http backend-active backend-emergency backend-candidate
compose --profile infrastructure up -d --wait --wait-timeout 180 database
compose --profile runtime run --rm --no-deps update-runner runner --network-transport-gate=close
compose --profile runtime run --rm --no-deps -e BONNI_UPDATE_BOOT_RECOVERY=true update-runner runner --once --boot-gate
info=$(compose --profile runtime run --rm --no-deps --entrypoint node update-runner "$cli" deployment-info)
version=$(printf '%s\n' "$info" | sed -n 's/^.*"version":"\([0-9][0-9A-Za-z.+-]*\)".*$/\1/p')
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] || exit 1
SYSTEM_VERSION="$version" compose --profile runtime up -d --no-deps --wait --wait-timeout 180 backend-active backend-emergency
SYSTEM_VERSION="$version" compose --profile runtime up -d --no-deps backend-active-http backend-emergency-http runtime-proxy
compose --profile runtime run --rm --no-deps update-runner runner --network-transport-gate=open
compose --profile runtime up -d --no-deps update-runner
