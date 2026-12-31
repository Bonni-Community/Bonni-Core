#!/usr/bin/env bash
# This source admission is changed only after hash-bound real Docker acceptance.
# A separately signed TESTCOPY changes this literal in its isolated copy only.
set -euo pipefail
readonly MANAGED_INSTALLATION_ADMITTED=false
if [[ "$MANAGED_INSTALLATION_ADMITTED" != true ]]; then
  echo 'CORE_X_MANAGED_DOCKER_ACCEPTANCE_REQUIRED: no changes made' >&2
  exit 78
fi
umask 077
readonly bundle=/opt/bonni-managed-core-x
readonly project=bonni-core-x-managed
readonly cli=/opt/bonni/core/deploy/core-x/update/profile-cli.mjs
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
[[ "$here" == "$bundle" && "$EUID" == 0 ]] || { echo MANAGED_FIXED_ROOT_AND_ROOT_USER_REQUIRED >&2; exit 1; }
[[ -d "$bundle" && ! -L "$bundle" && $(stat -c %u "$bundle") == 0 && $(stat -c %a "$bundle") == 700 ]] || exit 1
action=${1:-}; password_file=${2:-}
[[ "$action" == fresh && $# == 2 && "$password_file" == /* ]] || { echo 'Usage: install.sh fresh /private/admin-password-file' >&2; exit 2; }
for file in "$bundle/release.env" "$bundle/compose.yaml"; do
  [[ -f "$file" && ! -L "$file" && $(stat -c %u "$file") == 0 ]] || exit 1
  [[ $((8#$(stat -c %a "$file") & 8#022)) == 0 ]] || exit 1
done
# Parse data only; release.env is never sourced or evaluated as shell code.
one() { local key=$1; [[ $(grep -c "^$key=" "$bundle/release.env") == 1 ]] || return 1; sed -n "s/^$key=//p" "$bundle/release.env"; }
image=$(one BONNI_CORE_IMAGE); major=$(one BONNI_POSTGRES_MAJOR); version=$(one SYSTEM_VERSION); abi=$(one BONNI_ADDON_APPARMOR_ABI)
[[ "$image" =~ ^sha256:[a-f0-9]{64}$ && ( "$major" == 16 || "$major" == 18 ) && ( "$abi" == 3 || "$abi" == 4 ) ]] || exit 1
if [[ -n "${DOCKER_CONTEXT:-}" ]]; then endpoint=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
elif [[ -n "${DOCKER_HOST:-}" ]]; then endpoint=$DOCKER_HOST
else context=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context show); endpoint=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context inspect "$context" --format '{{.Endpoints.docker.Host}}'); fi
[[ "$endpoint" == unix:///* && "$endpoint" != *$'\n'* && -S "${endpoint#unix://}" ]] || { echo MANAGED_LOCAL_UNIX_DAEMON_REQUIRED >&2; exit 1; }
docker_local(){ env -u DOCKER_CONTEXT -u DOCKER_HOST docker --host "$endpoint" "$@"; }
verified_cli(){ docker_local run --rm -i --pull never --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --entrypoint node "$image" "$cli" "$1"; }
verified_cli release < "$bundle/release.env" > /dev/null
identity=$(verified_cli identity </dev/null)
[[ "$identity" == *'"admitted":true'* && "$identity" == *"\"postgresMajor\":$major"* && "$identity" == *"\"version\":\"$version\""* ]] || { echo MANAGED_IMAGE_IDENTITY_REJECTED >&2; exit 1; }
for key in BONNI_CORE_IMAGE BONNI_RESTORE_HELPER_IMAGE BONNI_UPDATE_RUNNER_IMAGE BONNI_HTTP_PROXY_IMAGE BONNI_RUNTIME_PROXY_IMAGE BONNI_DATABASE_IMAGE; do
  reference=$(one "$key"); [[ $(docker_local image inspect --format '{{.Os}}/{{.Architecture}}' "$reference") == linux/amd64 ]] || exit 1
done
for key in BONNI_RESTORE_HELPER_IMAGE BONNI_UPDATE_RUNNER_IMAGE; do
  reference=$(one "$key")
  actual=$(docker_local run --rm --pull never --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --entrypoint node "$reference" "$cli" identity)
  [[ "$actual" == "$identity" ]] || { echo MANAGED_HELPER_IMAGE_IDENTITY_REJECTED >&2; exit 1; }
done
for key in BONNI_HTTP_PROXY_IMAGE BONNI_RUNTIME_PROXY_IMAGE; do
  reference=$(one "$key"); [[ $(docker_local image inspect --format '{{index .Config.Labels "org.bonni.core.base-image"}}' "$reference") == "$image" ]] || { echo MANAGED_PROXY_IMAGE_BINDING_REJECTED >&2; exit 1; }
done
database_image=$(one BONNI_DATABASE_IMAGE)
database_version=$(docker_local run --rm --pull never --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --entrypoint postgres "$database_image" --version)
[[ "$database_version" =~ \(PostgreSQL\)[[:space:]]$major(\.|[[:space:]]|$) ]] || { echo MANAGED_DATABASE_IMAGE_MAJOR_REJECTED >&2; exit 1; }
# Keep the existing host policy intact: run its real 17-check proof without
# passing the old five-service validator a new service topology.
admission=$({ printf '{"profile":"core-x-managed/v1","hostProjectRoot":"%s","postgresMajor":%s,"existingResources":[],"config":' "$bundle" "$major"; cat "$bundle/compose.yaml"; printf '}'; } | verified_cli preflight)
[[ "$admission" == *'"canInstall":true'* && "$admission" == *'"readiness":"admitted"'* ]] || { echo MANAGED_SOURCE_ADMISSION_REJECTED >&2; exit 78; }
exec 9>"$bundle/.operation.lock"
flock -n 9 || { echo MANAGED_HOST_OPERATION_BUSY >&2; exit 1; }
DOCKER_HOST="$endpoint" DOCKER_CONTEXT= bash "$bundle/addon-isolation/host-policy.sh" check "$image" "$abi" > "$bundle/host-proof.json"
existing_containers=$(docker_local container ls -a --filter "label=com.docker.compose.project=$project" --format '{{.ID}}')
[[ -z "$existing_containers" ]] || { echo MANAGED_FRESH_RESOURCES_REQUIRED >&2; exit 1; }
existing_volumes=$(docker_local volume ls --format '{{.Name}}')
while IFS= read -r name; do [[ "$name" != "${project}_"* ]] || { echo MANAGED_EXISTING_VOLUME_REJECTED >&2; exit 1; }; done <<< "$existing_volumes"
existing_networks=$(docker_local network ls --format '{{.Name}}')
while IFS= read -r name; do [[ "$name" != "${project}_"* ]] || { echo MANAGED_EXISTING_NETWORK_REJECTED >&2; exit 1; }; done <<< "$existing_networks"
for role in active rollback emergency; do
  existing_tag=$(docker_local image ls --quiet "$project-system:$role")
  [[ -z "$existing_tag" ]] || { echo MANAGED_EXISTING_IMAGE_TAG_REJECTED >&2; exit 1; }
done
# All host/image/layout checks completed. Only now read or create credentials.
[[ -f "$password_file" && ! -L "$password_file" && $(stat -c %u "$password_file") == 0 && $(stat -c %a "$password_file") == 600 && $(wc -c < "$password_file") -ge 12 ]] || { echo MANAGED_PRIVATE_ADMIN_PASSWORD_REQUIRED >&2; exit 1; }
[[ ! -e "$bundle/.secrets" && -d "$bundle/trusted-update-keys" && ! -L "$bundle/trusted-update-keys" ]] || { echo MANAGED_FRESH_SECRETS_REQUIRED >&2; exit 1; }
compgen -G "$bundle/trusted-update-keys/*.pem" > /dev/null || { echo MANAGED_RELEASE_PUBLIC_KEY_REQUIRED >&2; exit 1; }
mkdir -m 0700 "$bundle/.secrets"
for name in database_password master_key candidate_database_password; do openssl rand -hex 32 > "$bundle/.secrets/$name"; chmod 0644 "$bundle/.secrets/$name"; done
cp -- "$password_file" "$bundle/.secrets/initial_admin_password"; chmod 0644 "$bundle/.secrets/initial_admin_password"
compose_sha=$(sha256sum "$bundle/compose.yaml" | cut -d' ' -f1)
compose(){ [[ $(sha256sum "$bundle/compose.yaml" | cut -d' ' -f1) == "$compose_sha" ]] || exit 1; docker_local compose --project-name "$project" --project-directory "$bundle" --env-file "$bundle/release.env" -f "$bundle/compose.yaml" "$@"; }
for role in active rollback emergency; do docker_local image tag "$image" "$project-system:$role"; done
compose --profile maintenance run --rm --no-deps managed-init
compose --profile infrastructure up -d --wait --wait-timeout 180 database
compose --profile maintenance run --rm --no-deps database-bootstrap
if [[ -f "$bundle/app-install/package.zip" ]]; then
  [[ ! -L "$bundle/app-install/package.zip" && -f "$bundle/app-install/filename.txt" && ! -L "$bundle/app-install/filename.txt" ]] || exit 1
  filename=$(cat "$bundle/app-install/filename.txt"); [[ "$filename" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}\.zip$ ]] || exit 1
  package_sha=$(sha256sum "$bundle/app-install/package.zip" | cut -d' ' -f1)
  compose --profile maintenance run --rm --no-deps app-install install-app "$filename" "$package_sha"
fi
compose --profile maintenance run --rm --no-deps restore-profile-init
compose --profile runtime run --rm --no-deps update-runner runner --network-transport-gate=close
compose --profile runtime run --rm --no-deps -e BONNI_UPDATE_BOOT_RECOVERY=true update-runner runner --provision-emergency
compose --profile runtime run --rm --no-deps -e BONNI_UPDATE_BOOT_RECOVERY=true update-runner runner --once --boot-gate
compose --profile runtime up -d --no-deps --wait --wait-timeout 180 backend-active backend-emergency
compose --profile runtime up -d --no-deps backend-active-http backend-emergency-http runtime-proxy
compose --profile runtime run --rm --no-deps update-runner runner --network-transport-gate=open
compose --profile runtime up -d --no-deps update-runner
echo 'Managed Core-x installation started; retain host-proof.json and verify acceptance results.'
