#!/usr/bin/env bash
# Select only a platform whose image identity is already locally pinned.
bonni_image_platform() {
  local image=$1 inspected
  inspected=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image") || return 1
  case "$inspected" in
    linux/amd64|linux/arm64) printf '%s\n' "$inspected" ;;
    linux/arm) echo CORE_CONTAINER_NODE24_ARMV7_UNAVAILABLE >&2; return 1 ;;
    *) echo CORE_CONTAINER_PLATFORM_INVALID >&2; return 1 ;;
  esac
}
bonni_bind_platform() {
  local image=$1 platform
  platform=$(bonni_image_platform "$image") || return 1
  if [[ -n "${BONNI_CONTAINER_PLATFORM:-}" && "$BONNI_CONTAINER_PLATFORM" != "$platform" ]]; then
    echo CORE_CONTAINER_PLATFORM_MISMATCH >&2; return 1
  fi
  export BONNI_CONTAINER_PLATFORM=$platform
  case "$platform" in
    linux/amd64) BONNI_SECCOMP_BASENAME=seccomp-amd64.json ;;
    linux/arm64) BONNI_SECCOMP_BASENAME=seccomp-arm64.json ;;
  esac
  export BONNI_SECCOMP_BASENAME
}
bonni_require_native_platform() {
  local native
  case "$(uname -m)" in
    x86_64|amd64) native=linux/amd64 ;;
    aarch64|arm64) native=linux/arm64 ;;
    *) echo CORE_CONTAINER_NATIVE_HOST_REQUIRED >&2; return 1 ;;
  esac
  [[ "$native" == "$BONNI_CONTAINER_PLATFORM" ]] || { echo CORE_CONTAINER_NATIVE_HOST_REQUIRED >&2; return 1; }
}
