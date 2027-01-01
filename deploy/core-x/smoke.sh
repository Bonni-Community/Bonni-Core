#!/usr/bin/env bash
set -euo pipefail
# Fixed diagnostics only. Callers may expose this allowlisted phase, never raw logs.
smoke_phase() {
  case "$1" in
    daemon|host-policy|workspace|integrity|unsigned-rejection|mutation-build|mutation-rejection|compose-config|compose-host-policy|database|bootstrap|start|probe|restart|resume|cleanup)
      printf 'BONNI_CORE_SMOKE_PHASE:%s\n' "$1" >&2 ;;
    *) return 2 ;;
  esac
}
source_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
smoke_phase daemon
source "$source_directory/addon-isolation/local-daemon.sh"
source "$source_directory/addon-isolation/platform.sh"
signed_image=${1:?Signed Core image required}
database_image=${2:?PostgreSQL image required}
proxy_image=${3:?nginx image required}
unsigned_image=${4:-}
abi=${BONNI_ADDON_ISOLATION_ABI:?Explicit AppArmor ABI3/4 opt-in required}
[[ "$abi" == 3 || "$abi" == 4 ]] || exit 1
smoke_phase host-policy
signed_image=$(docker image inspect --format '{{.Id}}' "$signed_image")
bonni_bind_platform "$signed_image"
env -u DOCKER_CONTEXT DOCKER_HOST="$BONNI_DOCKER_ENDPOINT" bash "$source_directory/addon-isolation/host-policy.sh" check "$signed_image" "$abi" >/dev/null
smoke_phase workspace
workspace=$(mktemp -d)
project="bonni-smoke-$RANDOM-$$"
mutated_image="bonni-smoke-mutated:$RANDOM-$$"
mutation_base_image="bonni-smoke-base:smoke-$$-${workspace##*/}"
mutation_base_owned=false
compose=(docker compose --project-name "$project" --project-directory "$workspace" --env-file "$workspace/.env" -f "$workspace/compose.yaml" -f "$workspace/addon-isolation/compose-abi$abi.yaml")
cleanup() {
  "${compose[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$mutated_image" >/dev/null 2>&1 || true
  local base_cleanup_failed=false current_base_id
  if [[ "$mutation_base_owned" == true ]]; then
    current_base_id=$(docker image inspect --format '{{.Id}}' "$mutation_base_image" 2>/dev/null || true)
    if [[ "$current_base_id" == "$signed_image" ]]; then
      if docker image inspect --format '{{range .RepoTags}}{{println .}}{{end}}' "$signed_image" 2>/dev/null | grep -Fxqv -- "$mutation_base_image"; then
        docker image rm "$mutation_base_image" >/dev/null 2>&1 || base_cleanup_failed=true
      else
        printf 'Synthetic base cleanup retained the last tag to preserve the original image.\n' >&2
        base_cleanup_failed=true
      fi
    elif [[ -n "$current_base_id" ]]; then
      printf 'Synthetic base cleanup found a foreign image; its tag was retained.\n' >&2
      base_cleanup_failed=true
    fi
  fi
  rm -rf -- "$workspace"
  if [[ "$base_cleanup_failed" == true ]]; then
    smoke_phase cleanup
    printf 'Synthetic mutation base cleanup did not complete; refusing successful smoke status.\n' >&2
    exit 1
  fi
}
trap cleanup EXIT
cp "$source_directory/compose.yaml" "$source_directory/nginx.conf" "$workspace/"
cp -R "$source_directory/addon-isolation" "$workspace/addon-isolation"
# Bind interpolation to this exact verified project-local policy.
export BONNI_ADDON_SECCOMP_FILE="$(cd -- "$workspace/addon-isolation" && pwd -P)/$BONNI_SECCOMP_BASENAME"
mkdir -m 0700 "$workspace/.secrets"
for name in database-password master-key; do
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$workspace/.secrets/$name"
done
printf 'Synthetic!Smoke-%s-Core' "$RANDOM" > "$workspace/.secrets/admin-password"
chmod 0644 "$workspace"/.secrets/*
printf 'BONNI_CORE_IMAGE=%s\nBONNI_DATABASE_IMAGE=%s\nBONNI_PROXY_IMAGE=%s\nBONNI_HTTP_BIND=127.0.0.1\nBONNI_HTTP_PORT=0\nBONNI_SYSTEM_NAME=Synthetic-Smoke\n' \
  "$signed_image" "$database_image" "$proxy_image" > "$workspace/.env"

smoke_phase integrity
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true "$signed_image" verify
expect_integrity_rejection() {
  local image=$1
  local expected=$2
  if docker run --rm "$image" verify > "$workspace/rejected.log" 2>&1; then
    printf 'Invalid Core image unexpectedly passed integrity verification.\n' >&2; exit 1
  fi
  grep -Fq "$expected" "$workspace/rejected.log"
}
smoke_phase unsigned-rejection
if [[ -n "$unsigned_image" ]]; then expect_integrity_rejection "$unsigned_image" INTEGRITY_MANIFEST_MISSING; fi
smoke_phase mutation-build
mkdir "$workspace/mutation"
printf 'ARG IMAGE\nFROM ${IMAGE}\nUSER root\nRUN printf "\\n// synthetic integrity drift\\n" >> /opt/bonni/core/apps/api/dist/main.js\nUSER 1000:1000\n' > "$workspace/mutation/Dockerfile"
# BuildKit needs a local repository tag in FROM, rather than a bare image ID.
# Keep every verification and deployment pinned to the original immutable ID.
if docker image inspect "$mutation_base_image" >/dev/null 2>&1; then
  printf 'Synthetic mutation base tag already exists; refusing to replace it.\n' >&2; exit 1
fi
docker tag "$signed_image" "$mutation_base_image"
mutation_base_owned=true
assert_mutation_base() {
  [[ "$(docker image inspect --format '{{.Id}}' "$mutation_base_image")" == "$signed_image" ]] || {
    printf 'Synthetic mutation base tag changed; refusing the smoke result.\n' >&2; return 1
  }
}
assert_mutation_base
docker build --network=none --pull=false --build-arg "IMAGE=$mutation_base_image" -t "$mutated_image" "$workspace/mutation"
assert_mutation_base
smoke_phase mutation-rejection
expect_integrity_rejection "$mutated_image" INTEGRITY_MISMATCH

smoke_phase compose-config
"${compose[@]}" --profile maintenance config --format json > "$workspace/compose.json"
smoke_phase compose-host-policy
env -u DOCKER_CONTEXT DOCKER_HOST="$BONNI_DOCKER_ENDPOINT" bash "$workspace/addon-isolation/host-policy.sh" check "$signed_image" "$abi" "$workspace/compose.json" >/dev/null
smoke_phase database
"${compose[@]}" up -d --wait database
smoke_phase bootstrap
"${compose[@]}" run --rm bootstrap
smoke_phase start
"${compose[@]}" up -d --wait --wait-timeout 180 core proxy
smoke_phase probe
address=$("${compose[@]}" port core 8080)
node "$source_directory/smoke-probe.mjs" "http://$address" "$workspace/.secrets/admin-password" "$workspace/record.json" create
smoke_phase restart
"${compose[@]}" restart core
"${compose[@]}" up -d --wait --wait-timeout 180 core proxy
smoke_phase resume
address=$("${compose[@]}" port core 8080)
node "$source_directory/smoke-probe.mjs" "http://$address" "$workspace/.secrets/admin-password" "$workspace/record.json" resume
printf 'Signed-container installation smoke passed, including persistent restart and integrity rejection.\n'
