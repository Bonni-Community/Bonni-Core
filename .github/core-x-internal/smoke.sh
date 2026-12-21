#!/usr/bin/env bash
set -euo pipefail
source_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
signed_image=${1:?Signed Core image required}
database_image=${2:?PostgreSQL image required}
proxy_image=${3:?nginx image required}
unsigned_image=${4:?Unsigned reference image required}
module_inputs=${5:?Module build directory required}
version=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$signed_image")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-x-DEV[1-9][0-9]*)?$ ]]
[[ -d $module_inputs ]]
workspace=$(mktemp -d)
project="bonni-smoke-$RANDOM-$$"
mutated_image="bonni-smoke-mutated:$RANDOM-$$"
compose=(docker compose --project-name "$project" --project-directory "$workspace" --env-file "$workspace/.env" -f "$workspace/compose.yaml")
cleanup() {
  "${compose[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$mutated_image" >/dev/null 2>&1 || true
  rm -rf -- "$workspace"
}
trap cleanup EXIT
cp "$source_directory/compose.yaml" "$source_directory/nginx.conf" "$workspace/"
# The runner uses umask 077. nginx reads only this bind-mounted public config.
chmod 0644 "$workspace/nginx.conf"
mkdir -m 0700 "$workspace/.secrets"
for name in database-password master-key; do
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$workspace/.secrets/$name"
done
printf 'Synthetic!Smoke-%s-Core' "$RANDOM" > "$workspace/.secrets/admin-password"
chmod 0644 "$workspace"/.secrets/*
printf 'BONNI_CORE_IMAGE=%s\nBONNI_DATABASE_IMAGE=%s\nBONNI_PROXY_IMAGE=%s\nBONNI_HTTP_BIND=127.0.0.1\nBONNI_HTTP_PORT=0\nBONNI_SYSTEM_NAME=Synthetic-Smoke\n' \
  "$signed_image" "$database_image" "$proxy_image" > "$workspace/.env"

docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges "$signed_image" verify
expect_integrity_rejection() {
  local image=$1
  local expected=$2
  if docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges "$image" verify > "$workspace/rejected.log" 2>&1; then
    printf 'Invalid Core image unexpectedly passed integrity verification.\n' >&2; exit 1
  fi
  grep -Fq "$expected" "$workspace/rejected.log"
}
expect_integrity_rejection "$unsigned_image" INTEGRITY_MANIFEST_MISSING
mkdir "$workspace/mutation"
printf 'ARG IMAGE\nFROM ${IMAGE}\nUSER root\nRUN printf "\\n// synthetic integrity drift\\n" >> /opt/bonni/core/apps/api/dist/main.js\nUSER 1000:1000\n' > "$workspace/mutation/Dockerfile"
docker build --network=none --pull=false --build-arg "IMAGE=$signed_image" -t "$mutated_image" "$workspace/mutation"
expect_integrity_rejection "$mutated_image" INTEGRITY_MISMATCH

"${compose[@]}" up -d --wait database
# A private, disposable volume carries schema inputs for the fresh database.
# It contains no installed application binaries, credentials or live data.
tar -C "$module_inputs" -cf - . | "${compose[@]}" run --rm -T --no-deps --entrypoint tar \
  bootstrap -C /opt/bonni/core/modules --no-same-owner --no-overwrite-dir -xf -
"${compose[@]}" run --rm --no-deps bootstrap
"${compose[@]}" up -d --wait --wait-timeout 180 core proxy
address=$("${compose[@]}" port core 8080)
node "$source_directory/smoke-probe.mjs" "http://$address" "$workspace/.secrets/admin-password" "$workspace/record.json" create "$version"
"${compose[@]}" restart core
"${compose[@]}" up -d --wait --wait-timeout 180 core proxy
address=$("${compose[@]}" port core 8080)
node "$source_directory/smoke-probe.mjs" "http://$address" "$workspace/.secrets/admin-password" "$workspace/record.json" resume "$version"
printf 'Signed-container installation smoke passed, including persistent restart and integrity rejection.\n'
