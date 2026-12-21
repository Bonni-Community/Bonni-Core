#!/usr/bin/env bash
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "$0")" && pwd)
version=$(cat version.txt)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-x-DEV[1-9][0-9]*)?$ ]]
unsigned=bonni-core-x-prepared:local
signed="bonni-core-x:$version-amd64"
# No source paths, generated data, Docker output or database credentials in public Actions logs.
run_private() {
  local name=$1
  shift
  echo "$name"
  if ! "$@" >"$RUNNER_TEMP/bonni-task.log" 2>&1; then
    if [[ $GITHUB_EVENT_NAME == push ]]; then cp "$RUNNER_TEMP/bonni-task.log" "$RUNNER_TEMP/bonni-reference.log"; fi
    echo "$name fehlgeschlagen" >&2
    exit 1
  fi
}
trap 'rm -f -- "$RUNNER_TEMP/bonni-task.log"' EXIT
base_image() {
  local tag=$1 digest
  docker pull --platform=linux/amd64 "$tag" > /dev/null
  digest=$(docker image inspect --format '{{index .RepoDigests 0}}' "$tag")
  [[ $digest =~ ^(docker.io/library/)?(node|postgres|nginx)@sha256:[a-f0-9]{64}$ ]]
  echo "$digest"
}
if [[ $1 == prepare ]]; then
  args=(source.zip "$version" source)
  if [[ -f modules.zip ]]; then args+=(modules.zip); fi
  run_private 'Archiv und Dateiprüfsummen' python3 -I "$here/extract.py" "${args[@]}"
  run_private 'Startdateien und Prüfschlüssel' node "$here/prepare-context.mjs" source
  # The final image runs as uid 1000. Keep the parent workspace private, while
  # permitting the unprivileged user to traverse the copied build directories.
  find source -type d -exec chmod 0755 {} +
  find source -type f -exec chmod 0644 {} +
  db=$(base_image postgres:16.14-bookworm)
  proxy=$(base_image nginx:stable-bookworm)
  node_image=$(base_image node:24.24.0-bookworm-slim)
  printf '%s\n' "$db" "$proxy" > images.txt
  run_private 'Core, Prisma und Schnittstellen' docker build --platform linux/amd64 \
    --target unsigned --file "$here/Dockerfile.dev" --build-arg "CORE_VERSION=$version" \
    --build-arg "NODE_IMAGE=$node_image" --build-arg "POSTGRES_IMAGE=$db" --tag "$unsigned" source
  container=$(docker create "$unsigned")
  docker cp "$container:/opt/bonni/core/CORE-INTEGRITY.pending.json" pending.json
  docker rm "$container" >/dev/null
  docker image inspect --format '{{.Id}}' "$unsigned" > unsigned.id
  if docker run --rm --network none --read-only "$unsigned" verify >"$RUNNER_TEMP/bonni-task.log" 2>&1; then exit 1; fi
  grep -Fq INTEGRITY_MANIFEST_MISSING "$RUNNER_TEMP/bonni-task.log"
elif [[ $1 == finish ]]; then
  [[ $(docker image inspect --format '{{.Id}}' "$unsigned") == "$(cat unsigned.id)" ]]
  mapfile -t images < images.txt
  run_private 'Signatur des gebauten Containers' docker build --platform linux/amd64 --network=none --pull=false \
    --file "$here/Dockerfile.signed" --build-arg "BONNI_UNSIGNED_IMAGE=$unsigned" --tag "$signed" signed-context
  run_private 'Start, Datenbank, Anmeldung, Neustart und Manipulationsschutz' \
    bash "$here/smoke.sh" "$signed" "${images[@]}" "$unsigned" "$PWD/source/modules"
  docker image inspect --format '{{.Id}}' "$signed" > image.id
  docker save "$signed" | gzip -1 > image.tar.gz
  docker image rm "$signed" >/dev/null
  gzip -dc image.tar.gz | docker load > /dev/null
  [[ $(docker image inspect --format '{{.Id}}' "$signed") == "$(cat image.id)" ]]
  run_private 'Exportiertes Image' docker run --rm --network none --read-only "$signed" verify
else
  exit 2
fi
