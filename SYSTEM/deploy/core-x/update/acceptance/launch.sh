#!/usr/bin/env bash
set -euo pipefail
umask 077
readonly root=/opt/bonni-managed-core-x-acceptance
readonly launcher=bonni-core-x-acceptance-launcher:local
readonly node_image=node@sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0
readonly docker_image=docker:29.6.2-cli@sha256:be132a9f282288de4afaf63379dff75711fda0147c6b72a9df44e51841402144
mode=${1:-}; input=${2:-}
[[ "$EUID" == 0 && ( "$mode" == prepare || "$mode" == run ) && $# == 2 ]] || { echo MANAGED_ACCEPTANCE_LAUNCH_ARGUMENTS_INVALID >&2; exit 2; }
[[ "$input" == "$root/acceptance/"*.json && -f "$input" && ! -L "$input" ]] || exit 1
[[ -d "$root" && ! -L "$root" && $(stat -c %u "$root") == 0 && $(stat -c %a "$root") == 700 ]] || { echo MANAGED_ACCEPTANCE_PRIVATE_ROOT_REQUIRED >&2; exit 1; }
cd -- "$root"
[[ -f acceptance/BUNDLE.sha256 && ! -L acceptance/BUNDLE.sha256 ]] || exit 1
sha256sum --check --strict --status acceptance/BUNDLE.sha256
if [[ -n "${DOCKER_CONTEXT:-}" ]]; then endpoint=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
elif [[ -n "${DOCKER_HOST:-}" ]]; then endpoint=$DOCKER_HOST
else context=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context show); endpoint=$(env -u DOCKER_CONTEXT -u DOCKER_HOST docker context inspect "$context" --format '{{.Endpoints.docker.Host}}'); fi
[[ "$endpoint" == unix:///* && "$endpoint" != *$'\n'* && -S "${endpoint#unix://}" ]] || { echo MANAGED_ACCEPTANCE_LOCAL_DAEMON_REQUIRED >&2; exit 1; }
docker_local(){ env -u DOCKER_CONTEXT -u DOCKER_HOST docker --host "$endpoint" "$@"; }
available_kib=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
free_kib=$(df -Pk "$root" | awk 'NR==2 {print $4}')
[[ "$available_kib" =~ ^[0-9]+$ && "$free_kib" =~ ^[0-9]+$ && "$available_kib" -ge 3145728 && "$free_kib" -ge 20971520 ]] || { echo MANAGED_ACCEPTANCE_INSUFFICIENT_RESOURCES >&2; exit 1; }
if [[ "$mode" == prepare ]]; then
 [[ "$input" == "$root/acceptance/input.json" && ! -e "$root/acceptance/plan.json" ]] || exit 1
 # No shared host policy is loaded or replaced by this launcher.
 [[ -r /sys/kernel/security/apparmor/profiles && $(cat /sys/module/apparmor/parameters/enabled) == Y && $(grep -Fxc 'bonni-core-addons-v1 (enforce)' /sys/kernel/security/apparmor/profiles) == 1 ]] || { echo MANAGED_ACCEPTANCE_EXISTING_APPARMOR_PROFILE_REQUIRED >&2; exit 1; }
 existing=$(docker_local image ls --quiet "$launcher"); [[ -z "$existing" ]] || { echo MANAGED_ACCEPTANCE_LAUNCHER_ALREADY_EXISTS >&2; exit 1; }
 docker_local build --pull=false --platform linux/amd64 --build-arg "NODE_IMAGE=$node_image" --build-arg "DOCKER_CLI_IMAGE=$docker_image" -f "$root/acceptance/launcher.Dockerfile" -t "$launcher" "$root/acceptance"
 docker_local run --rm --pull never --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --memory 768m --pids-limit 128 --cpus 1 --tmpfs /tmp:rw,nosuid,nodev,size=256m --mount "type=bind,src=${endpoint#unix://},dst=/var/run/docker.sock" --mount "type=bind,src=$root,dst=$root" "$launcher" "$root/acceptance/prepare.mjs" "$input"
else
 [[ "$input" == "$root/acceptance/plan.json" ]] || exit 1
 controller(){
  docker_local run --rm --pull never --network host --read-only --cap-drop ALL --security-opt no-new-privileges:true --memory 768m --pids-limit 128 --cpus 1 --tmpfs /tmp:rw,nosuid,nodev,size=256m --mount "type=bind,src=${endpoint#unix://},dst=/var/run/docker.sock" --mount "type=bind,src=$root,dst=$root" "$launcher" "$root/acceptance/run.mjs" "$input" "$1"
 }
 controller preflight
 for major in 16 18; do
  # The host proof reads real host securityfs, and executes the original signed
  # probe against this exact local daemon. Never substitute container sysfs.
  bash "$root/runtime$major/install.sh" fresh "$root/private/admin$major.password"
  controller "$major"
 done
fi
