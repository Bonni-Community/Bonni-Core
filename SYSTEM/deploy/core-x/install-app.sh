#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
# Bind interpolation to the bundled policy, ignoring inherited overrides.
[[ $# == 1 ]] || { printf 'Aufruf: bash install-app.sh /Pfad/App-vVERSION.zip\n' >&2; exit 2; }
source addon-isolation/local-daemon.sh
source addon-isolation/platform.sh
docker compose version >/dev/null
for required in .env release.env .secrets/database-password .secrets/master-key; do
  [[ -s "$required" ]] || { printf 'Zuerst die vollständige Bonni-Core-Installation einrichten.\n' >&2; exit 1; }
done
source_file=$(realpath -- "$1")
[[ -f "$source_file" && "$source_file" != *$'\n'* && "$source_file" != *:* ]] || { printf 'Ungültige Paketdatei.\n' >&2; exit 1; }
filename=$(basename -- "$source_file")
[[ "$filename" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}\.zip$ ]] || { printf 'Ungültiger Paketname.\n' >&2; exit 1; }
expected=$(sha256sum -- "$source_file")
expected=${expected%% *}
[[ "$expected" =~ ^[a-f0-9]{64}$ ]] || exit 1
mkdir -p .module-input
chmod 0700 .module-input
staged=$(mktemp "$PWD/.module-input/input-XXXXXXXX.zip")
cp -- "$source_file" "$staged"
chmod 0644 "$staged"
compose=(docker compose --env-file .env --env-file release.env)
if [[ -f .resolved-images.env ]]; then compose+=(--env-file .resolved-images.env); fi
abi=${BONNI_ADDON_ISOLATION_ABI:-$(sed -n 's/^BONNI_ADDON_ISOLATION_ABI=//p' .env)}
[[ "$abi" == 3 || "$abi" == 4 ]] || exit 1
compose+=(-f compose.yaml -f "addon-isolation/compose-abi$abi.yaml")
identity=$(sed -n 's/^BONNI_CORE_IMAGE=//p' .resolved-images.env)
[[ "$identity" =~ ^sha256:[a-f0-9]{64}$ ]] || exit 1
bonni_bind_platform "$identity"
export BONNI_ADDON_SECCOMP_FILE="$(cd -- addon-isolation && pwd -P)/$BONNI_SECCOMP_BASENAME"
"${compose[@]}" --profile maintenance config --format json > .module-input/compose.json
env -u DOCKER_CONTEXT DOCKER_HOST="$BONNI_DOCKER_ENDPOINT" bash addon-isolation/host-policy.sh check "$identity" "$abi" .module-input/compose.json > .addon-host-policy.json
rm -f -- .module-input/compose.json
stopped=false
cleanup() {
  local status=$?
  rm -f -- "$staged"
  if [[ "$stopped" == true ]]; then
    if ! "${compose[@]}" up -d --wait --wait-timeout 180 core proxy; then
      printf 'Bonni konnte nach der Wartung nicht vollständig gestartet werden. Bitte die Containerprotokolle prüfen.\n' >&2
      status=1
    fi
  fi
  exit "$status"
}
trap cleanup EXIT
"${compose[@]}" up -d --wait database
stopped=true
"${compose[@]}" stop proxy core
"${compose[@]}" run --rm --no-deps --volume "$staged:/run/bonni-install-package.zip:ro" \
  app-install install-app "$filename" "$expected"
printf 'Das signierte App-Paket wurde über die Core-Wartungsinstallation übernommen.\n'
