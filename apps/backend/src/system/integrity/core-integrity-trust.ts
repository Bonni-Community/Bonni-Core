/**
 * Publisher trust is compiled into the verifier. These public RELEASE keys are
 * copied deliberately from apps/APP-INSTALL-TRUST.json; that mutable file is
 * covered by the signed inventory, never used to enroll a key at startup.
 * A publisher-key rotation therefore requires a release of this verifier.
 */
export const CORE_INTEGRITY_TRUSTED_KEYS: Readonly<Record<string, string>> = Object.freeze({
  'bonni-release-set-01': '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAyulAGehQth9XnZxIwsRvwxKpJ388y9Yq16sz6kN4m6Q=\n-----END PUBLIC KEY-----\n',
});
