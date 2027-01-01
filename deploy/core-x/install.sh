#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
# Bind interpolation to the bundled policy, ignoring inherited overrides.

mode=${1:-install}
if [[ "$mode" != install && "$mode" != update && "$mode" != offline ]]; then
  printf 'Aufruf: bash install.sh [install|update|offline]\n' >&2
  exit 2
fi
source addon-isolation/local-daemon.sh
source addon-isolation/platform.sh
docker compose version >/dev/null
[[ -f release.env && -f SHA256SUMS ]] || { echo 'Vollständiges geprüftes Release-Paket erforderlich.' >&2; exit 1; }
sha256sum --check SHA256SUMS
[[ -f .env ]] || cp settings.env.example .env
chmod 0600 .env
abi=${BONNI_ADDON_ISOLATION_ABI:-$(sed -n 's/^BONNI_ADDON_ISOLATION_ABI=//p' .env)}
[[ "$abi" == 3 || "$abi" == 4 ]] || { echo 'AppArmor-ABI3 oder4 ausdrücklich in BONNI_ADDON_ISOLATION_ABI wählen.' >&2; exit 1; }
identity=$(sed -n 's/^BONNI_CORE_IMAGE_ID=//p' release.env)
[[ "$identity" =~ ^sha256:[a-f0-9]{64}$ ]] || exit 1
# The signed bundled Core permits a real host proof before any registry call.
if ! docker image inspect "$identity" >/dev/null 2>&1; then
  [[ -f images/core.tar.gz ]] || { echo 'Signiertes lokales Core-Image oder gebündeltes Core-Archiv erforderlich.' >&2; exit 1; }
  gzip -dc images/core.tar.gz | docker load
fi
[[ $(docker image inspect --format '{{.Id}}' "$identity") == "$identity" ]]
bonni_bind_platform "$identity"
export BONNI_ADDON_SECCOMP_FILE="$(cd -- addon-isolation && pwd -P)/$BONNI_SECCOMP_BASENAME"
env -u DOCKER_CONTEXT DOCKER_HOST="$BONNI_DOCKER_ENDPOINT" bash addon-isolation/host-policy.sh check "$identity" "$abi" > .addon-host-policy.json
chmod 0600 .addon-host-policy.json
mkdir -p .secrets
chmod 0700 .secrets
if [[ "$mode" == update ]]; then
  for required in database-password master-key admin-password; do
    [[ -s ".secrets/$required" ]] || { printf 'Eine bestehende Installations-Geheimdatei fehlt. Vor einem Update .secrets vollständig wiederherstellen.\n' >&2; exit 1; }
  done
fi
new_secret() {
  local target=$1
  if [[ ! -f "$target" ]]; then
    (umask 077; od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$target")
  fi
  [[ -s "$target" ]] || { printf 'Eine Installations-Geheimdatei ist leer.\n' >&2; exit 1; }
}
new_secret .secrets/database-password
new_secret .secrets/master-key
if [[ ! -f .secrets/admin-password ]]; then
  [[ "$mode" != update ]] || { printf 'Die bestehende Installation einschließlich .secrets muss erhalten bleiben.\n' >&2; exit 1; }
  if [[ ! -t 0 ]]; then
    printf 'Bitte zuerst das anfängliche Admin-Kennwort in .secrets/admin-password hinterlegen oder den Installer interaktiv starten.\n' >&2
    exit 1
  fi
  IFS= read -r -s -p 'Anfängliches Bonni-Admin-Kennwort: ' admin_password
  printf '\n'
  IFS= read -r -s -p 'Kennwort wiederholen: ' admin_confirmation
  printf '\n'
  [[ "$admin_password" == "$admin_confirmation" && ${#admin_password} -ge 8 ]] || { printf 'Kennwörter stimmen nicht überein oder sind zu kurz.\n' >&2; exit 1; }
  (umask 077; printf '%s' "$admin_password" > .secrets/admin-password)
  unset admin_password admin_confirmation
fi
# Compose bind-mounted secrets retain host ownership. The private directory
# blocks traversal by other host users; readable files permit the unprivileged
# container UID to read only the secrets explicitly mounted into that service.
chmod 0644 .secrets/database-password .secrets/master-key .secrets/admin-password

printf 'BONNI_CORE_IMAGE=%s\nBONNI_PULL_POLICY=never\n' "$identity" > .resolved-images.env
chmod 0600 .resolved-images.env
if [[ "$mode" == offline ]]; then
  for component in database proxy; do
    archive="images/$component.tar.gz"
    [[ -f "$archive" ]] || { printf 'Offline-Image fehlt: %s\n' "$archive" >&2; exit 1; }
    gzip -dc -- "$archive" | docker load
    case "$component" in
      database) key=BONNI_DATABASE_IMAGE_ID; target=BONNI_DATABASE_IMAGE ;;
      proxy) key=BONNI_PROXY_IMAGE_ID; target=BONNI_PROXY_IMAGE ;;
    esac
    component_id=$(sed -n "s/^$key=//p" release.env)
    [[ "$component_id" =~ ^sha256:[a-f0-9]{64}$ ]] || exit 1
    [[ $(docker image inspect --format '{{.Id}}' "$component_id") == "$component_id" ]] || exit 1
    printf '%s=%s\n' "$target" "$component_id" >> .resolved-images.env
  done
fi
compose=(docker compose --env-file .env --env-file release.env --env-file .resolved-images.env \
  -f compose.yaml -f "addon-isolation/compose-abi$abi.yaml")
if [[ "$mode" != offline ]]; then "${compose[@]}" pull --policy always database proxy; fi
"${compose[@]}" --profile maintenance config --format json > .addon-compose.json
env -u DOCKER_CONTEXT DOCKER_HOST="$BONNI_DOCKER_ENDPOINT" bash addon-isolation/host-policy.sh check "$identity" "$abi" .addon-compose.json > .addon-host-policy.json
rm -f -- .addon-compose.json
# Only after the protected probe/cleanup can secrets and DB enter the runtime.
"${compose[@]}" run --rm --no-deps bootstrap verify
"${compose[@]}" up -d --wait database
"${compose[@]}" run --rm bootstrap
"${compose[@]}" up -d --wait core proxy
printf 'Bonni Core ist gestartet. Benutzer: admin.\n'
printf 'Für App-Wartung und Updates die mitgelieferten Hostskripte install-app.sh und install.sh verwenden.\n'
printf 'Die Ordner .secrets und die Docker-Volumes bei Sicherung und Updates erhalten.\n'
