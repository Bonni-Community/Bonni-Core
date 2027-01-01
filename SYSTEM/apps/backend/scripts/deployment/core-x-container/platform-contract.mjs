// Canonical release targets. ARMv7 stays visible, but has no official Node24 base.
const descriptors = [
  { platform: 'linux/amd64', dockerPlatform: 'linux/amd64', nodeArch: 'x64', architecture: 'amd64', suffix: 'AMD64', runner: 'ubuntu-24.04', seccompFile: 'seccomp-amd64.json', seccompArchitecture: 'SCMP_ARCH_X86_64', buildable: true },
  { platform: 'linux/arm64', dockerPlatform: 'linux/arm64', nodeArch: 'arm64', architecture: 'arm64', suffix: 'ARM64', runner: 'ubuntu-24.04-arm', seccompFile: 'seccomp-arm64.json', seccompArchitecture: 'SCMP_ARCH_AARCH64', buildable: true },
  { platform: 'linux/arm/v7', dockerPlatform: 'linux/arm/v7', nodeArch: 'arm', architecture: 'arm', suffix: 'ARMv7', runner: null, seccompFile: null, seccompArchitecture: 'SCMP_ARCH_ARM', buildable: false, reason: 'CORE_CONTAINER_NODE24_ARMV7_UNAVAILABLE' },
].map(Object.freeze);
export const CORE_CONTAINER_PLATFORMS = Object.freeze(descriptors);
const fail = code => { throw Object.assign(new Error(code), { code }); };
export function platformDescriptor(value = 'linux/amd64', { allowUnavailable = false } = {}) {
  const found = descriptors.find(target => target.platform === value);
  if (!found) fail('CORE_CONTAINER_PLATFORM_INVALID');
  if (!allowUnavailable && !found.buildable) fail(found.reason);
  return found;
}
export function assertBuildablePlatform(value) { return platformDescriptor(value); }
export function canonicalPlatforms(values) {
  const input = typeof values === 'string' ? values.split(',') : values;
  if (!Array.isArray(input) || input.length < 1 || input.length > descriptors.length || new Set(input).size !== input.length) fail('CORE_CONTAINER_PLATFORMS_INVALID');
  for (const value of input) assertBuildablePlatform(value);
  return descriptors.filter(target => input.includes(target.platform)).map(target => target.platform);
}
