#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

mode=${1:-install}
if [[ "$mode" != install && "$mode" != update && "$mode" != offline ]]; then
  printf 'Aufruf: bash install.sh [install|update|offline]\n' >&2
  exit 2
fi
command -v docker >/dev/null
docker compose version >/dev/null
[[ -f release.env ]] || { printf 'Das geprüfte release.env fehlt. Bitte das vollständige Release-Paket verwenden.\n' >&2; exit 1; }
[[ -f SHA256SUMS ]] || { printf 'Die Prüfsummenliste des Release-Pakets fehlt.\n' >&2; exit 1; }
sha256sum --check SHA256SUMS

[[ -f .env ]] || cp settings.env.example .env
chmod 0600 .env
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

compose=(docker compose --env-file .env --env-file release.env)
if [[ "$mode" == offline ]]; then
  : > .resolved-images.env
  chmod 0600 .resolved-images.env
  for component in core database proxy; do
    archive="images/$component.tar.gz"
    [[ -f "$archive" ]] || { printf 'Offline-Image fehlt: %s\n' "$archive" >&2; exit 1; }
    gzip -dc -- "$archive" | docker load
    case "$component" in
      core) key=BONNI_CORE_IMAGE_ID; target=BONNI_CORE_IMAGE ;;
      database) key=BONNI_DATABASE_IMAGE_ID; target=BONNI_DATABASE_IMAGE ;;
      proxy) key=BONNI_PROXY_IMAGE_ID; target=BONNI_PROXY_IMAGE ;;
    esac
    identity=$(sed -n "s/^$key=//p" release.env)
    [[ "$identity" =~ ^sha256:[a-f0-9]{64}$ ]] || { printf 'Ungültige Offline-Image-Identität.\n' >&2; exit 1; }
    actual=$(docker image inspect --format '{{.Id}}' "$identity")
    [[ "$actual" == "$identity" ]] || { printf 'Offline-Image stimmt nicht mit dem Release überein.\n' >&2; exit 1; }
    tag="bonni-offline-$component:0.1.23"
    docker tag "$identity" "$tag"
    printf '%s=%s\n' "$target" "$tag" >> .resolved-images.env
  done
  printf 'BONNI_PULL_POLICY=never\n' >> .resolved-images.env
  compose+=(--env-file .resolved-images.env)
else
  "${compose[@]}" pull database bootstrap core proxy
fi

# Verify the pinned Core signature before starting or changing the database.
"${compose[@]}" run --rm --no-deps bootstrap verify
"${compose[@]}" up -d --wait database
"${compose[@]}" run --rm bootstrap
"${compose[@]}" up -d --wait core proxy
printf 'Bonni Core v0.1.23 ist gestartet. Benutzer: admin.\n'
printf 'Adresse und laufende Dienste: docker compose --env-file .env --env-file release.env ps\n'
printf 'Die Ordner .secrets und die Docker-Volumes bei Sicherung und Updates erhalten.\n'
