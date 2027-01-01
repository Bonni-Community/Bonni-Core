#!/usr/bin/env bash
set -euo pipefail
source_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$source_directory/addon-isolation/local-daemon.sh"
signed_image=${1:?Signed Core image required}
database_image=${2:?PostgreSQL image required}
proxy_image=${3:?nginx image required}
unsigned_image=${4:-}
abi=${BONNI_ADDON_ISOLATION_ABI:?Explicit AppArmor ABI3/4 opt-in required}
[[ "$abi" == 3 || "$abi" == 4 ]] || exit 1
signed_image=$(docker image inspect --format '{{.Id}}' "$signed_image")
env -u DOCKER_CONTEXT DOCKER_HOST="$BONNI_DOCKER_ENDPOINT" bash "$source_directory/addon-isolation/host-policy.sh" check "$signed_image" "$abi" >/dev/null
workspace=$(mktemp -d)
project="bonni-smoke-$RANDOM-$$"
mutated_image="bonni-smoke-mutated:$RANDOM-$$"
compose=(docker compose --project-name "$project" --project-directory "$workspace" --env-file "$workspace/.env" -f "$workspace/compose.yaml" -f "$workspace/addon-isolation/compose-abi$abi.yaml")
cleanup() {
  "${compose[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$mutated_image" >/dev/null 2>&1 || true
  rm -rf -- "$workspace"
}
trap cleanup EXIT
cp "$source_directory/compose.yaml" "$source_directory/nginx.conf" "$workspace/"
cp -R "$source_directory/addon-isolation" "$workspace/addon-isolation"
mkdir -m 0700 "$workspace/.secrets"
for name in database-password master-key; do
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$workspace/.secrets/$name"
done
printf 'Synthetic!Smoke-%s-Core' "$RANDOM" > "$workspace/.secrets/admin-password"
chmod 0644 "$workspace"/.secrets/*
printf 'BONNI_CORE_IMAGE=%s\nBONNI_DATABASE_IMAGE=%s\nBONNI_PROXY_IMAGE=%s\nBONNI_HTTP_BIND=127.0.0.1\nBONNI_HTTP_PORT=0\nBONNI_SYSTEM_NAME=Synthetic-Smoke\n' \
  "$signed_image" "$database_image" "$proxy_image" > "$workspace/.env"

docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true "$signed_image" verify
expect_integrity_rejection() {
  local image=$1
  local expected=$2
  if docker run --rm "$image" verify > "$workspace/rejected.log" 2>&1; then
    printf 'Invalid Core image unexpectedly passed integrity verification.\n' >&2; exit 1
  fi
  grep -Fq "$expected" "$workspace/rejected.log"
}
if [[ -n "$unsigned_image" ]]; then expect_integrity_rejection "$unsigned_image" INTEGRITY_MANIFEST_MISSING; fi
mkdir "$workspace/mutation"
printf 'ARG IMAGE\nFROM ${IMAGE}\nUSER root\nRUN printf "\\n// synthetic integrity drift\\n" >> /opt/bonni/core/apps/api/dist/main.js\nUSER 1000:1000\n' > "$workspace/mutation/Dockerfile"
docker build --network=none --pull=false --build-arg "IMAGE=$signed_image" -t "$mutated_image" "$workspace/mutation"
expect_integrity_rejection "$mutated_image" INTEGRITY_MISMATCH

"${compose[@]}" config --format json > "$workspace/compose.json"
env -u DOCKER_CONTEXT DOCKER_HOST="$BONNI_DOCKER_ENDPOINT" bash "$workspace/addon-isolation/host-policy.sh" check "$signed_image" "$abi" "$workspace/compose.json" >/dev/null
"${compose[@]}" up -d --wait database
"${compose[@]}" run --rm bootstrap
"${compose[@]}" up -d --wait --wait-timeout 180 core proxy
address=$("${compose[@]}" port core 8080)
node "$source_directory/smoke-probe.mjs" "http://$address" "$workspace/.secrets/admin-password" "$workspace/record.json" create
"${compose[@]}" restart core
"${compose[@]}" up -d --wait --wait-timeout 180 core proxy
address=$("${compose[@]}" port core 8080)
node "$source_directory/smoke-probe.mjs" "http://$address" "$workspace/.secrets/admin-password" "$workspace/record.json" resume
printf 'Signed-container installation smoke passed, including persistent restart and integrity rejection.\n'
