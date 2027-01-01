#!/usr/bin/env bash
# No host Node/Python/jq needed. Every daemon call uses this verified endpoint.
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
action=${1:-}
image=${2:-}
abi=${3:-}
config=${4:-}
[[ "$action" == check || "$action" == load-profile ]] || { echo 'BONNI_ADDON_HOST_POLICY_USAGE' >&2; exit 2; }
[[ $# == 3 || ( "$action" == check && $# == 4 ) ]] || { echo BONNI_ADDON_HOST_POLICY_ARGUMENTS_INVALID >&2; exit 2; }
[[ "$abi" == 3 || "$abi" == 4 ]] || { echo 'BONNI_ADDON_ABI_EXPLICIT_OPT_IN_REQUIRED' >&2; exit 1; }
# Explicit context takes precedence over DOCKER_HOST, as in Docker CLI.
if [[ -n "${DOCKER_CONTEXT:-}" ]]; then
  endpoint=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
elif [[ -n "${DOCKER_HOST:-}" ]]; then endpoint=$DOCKER_HOST
else
  context=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context show)
  endpoint=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context inspect "$context" --format '{{.Endpoints.docker.Host}}')
fi
[[ "$endpoint" == unix:///* && "$endpoint" != *$'\n'* && "$endpoint" != *$'\r'* && -S "${endpoint#unix://}" ]] \
  || { echo 'BONNI_ADDON_LOCAL_UNIX_DAEMON_REQUIRED' >&2; exit 1; }
docker_local() { env -u DOCKER_CONTEXT -u DOCKER_HOST docker --host "$endpoint" "$@"; }
id=$(docker_local image inspect --format '{{.Id}}' "$image")
[[ "$id" =~ ^sha256:[a-f0-9]{64}$ ]] || exit 1
docker() { docker_local "$@"; }
source "$here/platform.sh"
bonni_bind_platform "$id"
bonni_require_native_platform
scratch=$(mktemp -d)
name="bonni-addon-probe-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"
pending=false
validator() {
  docker_local run --rm -i --pull never --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true --entrypoint node "$id" \
    /opt/bonni/core/apps/backend/scripts/deployment/core-x-container/host-policy.mjs "$@"
}
absent() {
  local found
  found=$(docker_local container ls --all --no-trunc --filter "name=^/$name$" --format '{{.ID}}') || return 1
  [[ -z "$found" ]]
}
remove_probe() {
  [[ "$pending" == true ]] || return 0
  local actual
  if docker_local container inspect "$name" --format '{{json .}}' > "$scratch/cleanup-inspect.json" 2>/dev/null; then
    { printf '{"imageId":"%s","name":"%s","inspect":' "$id" "$name"; cat "$scratch/cleanup-inspect.json"; printf '}'; } \
      | validator owned > "$scratch/owned.json" || return 1
    actual=$(sed -n 's/^{"id":"\([a-f0-9]\{64\}\)"}$/\1/p' "$scratch/owned.json") || return 1
    [[ "$actual" =~ ^[a-f0-9]{64}$ ]] || return 1
    docker_local container inspect "$actual" --format '{{json .}}' > "$scratch/cleanup-inspect.json" || return 1
    { printf '{"imageId":"%s","name":"%s","id":"%s","inspect":' "$id" "$name" "$actual"; cat "$scratch/cleanup-inspect.json"; printf '}'; } \
      | validator owned >/dev/null || return 1
    docker_local container rm --force "$actual" >/dev/null || return 1
  fi
  absent || return 1
  pending=false
}
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if ! remove_probe; then echo 'BONNI_ADDON_PROBE_CLEANUP_UNCONFIRMED' >&2; status=1; fi
  if ! rm -rf -- "$scratch"; then status=1; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Compare host policy bytes against the original signature-protected image.
validator "profile-$abi" </dev/null > "$scratch/signed.profile"
cmp -- "$here/apparmor-abi$abi.profile" "$scratch/signed.profile"
validator seccomp-check < "$here/$BONNI_SECCOMP_BASENAME" >/dev/null
[[ $(cat /sys/module/apparmor/parameters/enabled) == Y ]] || exit 1
mount_features=$(cat /sys/kernel/security/apparmor/features/mount/mask)
for feature in mount umount pivot_root; do [[ " $mount_features " == *" $feature "* ]] || exit 1; done
if [[ "$abi" == 4 ]]; then
  namespaces=$(cat /sys/kernel/security/apparmor/features/namespaces/mask)
  [[ " $namespaces " == *' userns_create '* ]] || exit 1
else
  [[ ! -e /sys/kernel/security/apparmor/features/namespaces/mask ]] || exit 1
fi
if [[ "$action" == load-profile ]]; then
  [[ $EUID == 0 ]] || { echo 'BONNI_ADDON_PROFILE_LOAD_REQUIRES_ROOT' >&2; exit 1; }
  apparmor_parser --config-file /dev/null --skip-kernel-load --skip-cache --jobs 1 "$scratch/signed.profile" 2> "$scratch/parser.log"
  [[ ! -s "$scratch/parser.log" ]] || { cat "$scratch/parser.log" >&2; exit 1; }
  apparmor_parser --config-file /dev/null --replace --skip-cache --jobs 1 "$scratch/signed.profile" 2> "$scratch/parser.log"
  [[ ! -s "$scratch/parser.log" ]] || { cat "$scratch/parser.log" >&2; exit 1; }
  echo 'Bonni add-on AppArmor profile loaded; run check for the real Docker proof.'
  exit 0
fi
[[ $(grep -Fxc 'bonni-core-addons-v1 (enforce)' /sys/kernel/security/apparmor/profiles) == 1 ]] || exit 1
if [[ -n "$config" ]]; then
  [[ "$image" =~ ^sha256:[a-f0-9]{64}$ || "$image" =~ @sha256:[a-f0-9]{64}$ ]] || exit 1
  { printf '{"imageId":"%s","imageReference":"%s","config":' "$id" "$image"; cat -- "$config"; printf '}'; } \
    | validator compose --seccomp-file "$here/$BONNI_SECCOMP_BASENAME" >/dev/null
fi
printf '{"imageId":"%s","name":"%s","abi":%s}' "$id" "$name" "$abi" \
  | validator plan --seccomp-file "$here/$BONNI_SECCOMP_BASENAME" > "$scratch/probe.json"
# Mark pending before create: even a partially failed create must be cleaned.
pending=true
docker_local compose --project-name "$name" -f "$scratch/probe.json" create --no-build --pull never addon-probe >&2
docker_local container inspect "$name" --format '{{json .}}' > "$scratch/inspect.json"
docker_local image inspect "$id" --format '{{json .Config}}' > "$scratch/env.json"
{ printf '{"imageId":"%s","name":"%s","inspect":' "$id" "$name"; cat "$scratch/inspect.json";
  printf ',"imageConfig":'; cat "$scratch/env.json"; printf '}'; } | validator inspect >/dev/null
timeout --signal=TERM --kill-after=5s 90s env -u DOCKER_CONTEXT -u DOCKER_HOST \
  docker --host "$endpoint" start --attach "$name" > "$scratch/runtime.json"
[[ $(docker_local container wait "$name") == 0 ]] || exit 1
validator probe-result < "$scratch/runtime.json" > "$scratch/result.json"
# Emit a positive receipt only after confirmed removal of the exact owned ID.
remove_probe
result=$(cat "$scratch/result.json")
printf '{"schema":"bonni.addon-host-policy/v1","ready":true,"profile":"bonni-core-addons-v1","imageId":"%s","abi":%s,"runtimeProbe":%s}\n' \
  "$id" "$abi" "$result" | validator host-proof > "$scratch/proof.json"
proof=$(cat "$scratch/proof.json")
rm -rf -- "$scratch"
trap - EXIT INT TERM
printf '%s\n' "$proof"
