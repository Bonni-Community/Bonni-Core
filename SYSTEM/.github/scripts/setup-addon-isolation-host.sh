#!/usr/bin/env bash
# Disposable native GitHub Linux runner only. Not a production installer.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux && $EUID != 0 ]] || exit 1
case ${BONNI_CONTAINER_PLATFORM:-linux/amd64} in
  linux/amd64) [[ ${RUNNER_ARCH:-} == X64 && $(uname -m) == x86_64 ]] ;;
  linux/arm64) [[ ${RUNNER_ARCH:-} == ARM64 && $(uname -m) == aarch64 ]] ;;
  *) echo CORE_CONTAINER_NATIVE_HOST_REQUIRED >&2; exit 1 ;;
esac
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
cd -- "$root"
sudo apt-get update
sudo apt-get install -y --no-install-recommends gcc libc6-dev meson ninja-build libcap-dev pkg-config util-linux apparmor-utils
node deploy/core-x/addon-isolation/generate.mjs --check
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
printf '%s  %s\n' 3f66d9e3f85396f6d7d7fbd2859f277e4fd3a9303341bfe2ff325251bda65fd4 vendor/bubblewrap/bubblewrap-0.12.0.git.tar.gz | sha256sum --check -
tar -xzf vendor/bubblewrap/bubblewrap-0.12.0.git.tar.gz -C "$work"
meson setup "$work/build" "$work/bubblewrap-0.12.0" --prefix=/usr -Dman=disabled -Dtests=false \
  -Dselinux=disabled -Dbash_completion=disabled -Dzsh_completion=disabled
meson compile -C "$work/build"
"$work/build/bwrap" --version | grep -Fx 'bubblewrap 0.12.0'
sudo install -o root -g root -m 0755 "$work/build/bwrap" /usr/bin/bwrap
for option in disable-userns assert-userns-disabled seccomp info-fd size die-with-parent; do
  /usr/bin/bwrap --help | grep -F -- "--$option"
done
[[ $(sudo cat /sys/module/apparmor/parameters/enabled) == Y ]]
features=$(sudo cat /sys/kernel/security/apparmor/features/mount/mask)
for feature in mount umount pivot_root; do [[ " $features " == *" $feature "* ]]; done
namespaces=$(sudo cat /sys/kernel/security/apparmor/features/namespaces/mask)
[[ " $namespaces " == *' userns_create '* ]]
profile=deploy/core-x/addon-isolation/apparmor-abi4.profile
sudo apparmor_parser --config-file /dev/null --skip-kernel-load --skip-cache --jobs 1 "$profile" 2> "$work/parser.log"
[[ ! -s "$work/parser.log" ]] || { cat "$work/parser.log" >&2; exit 1; }
sudo apparmor_parser --config-file /dev/null --replace --skip-cache --jobs 1 "$profile" 2> "$work/parser.log"
[[ ! -s "$work/parser.log" ]] || { cat "$work/parser.log" >&2; exit 1; }
sudo grep -Fx 'bonni-core-addons-v1 (enforce)' /sys/kernel/security/apparmor/profiles
aa-exec -p bonni-core-addons-v1 -- node -e "const fs=require('node:fs'); if(fs.readFileSync('/proc/self/attr/current','utf8').trim()!=='bonni-core-addons-v1 (enforce)')process.exit(1)"
