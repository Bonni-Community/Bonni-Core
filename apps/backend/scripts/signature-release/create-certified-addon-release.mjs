#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readMasterKeyFromStdin } from './create-certified-github-release.mjs';
import { prepareAddonSigningInput, prepareAddonTrustCandidate, signAddonRelease } from './certified-addon-release.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
export function parseAddonReleaseArguments(argv) {
  const command = argv[0];
  const flags = command === 'prepare'
    ? ['--source', '--output', '--addon-id', '--minimum-core-version', '--sequence', '--notes-file']
    : command === 'sign'
      ? ['--input', '--input-sha256', '--keystore', '--trust', '--trust-sha256', '--core-version']
      : command === 'trust-candidate'
        ? ['--existing-trust', '--existing-trust-sha256', '--public-trust', '--public-trust-sha256', '--output'] : null;
  if (!flags) fail('ADDON_PUBLISH_ARGUMENTS_INVALID');
  const values = new Map(); let stdin = false;
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    if (command === 'sign' && flag === '--master-key-stdin') {
      if (stdin) fail('ADDON_PUBLISH_ARGUMENTS_INVALID'); stdin = true; continue;
    }
    const selectTarget = command === 'trust-candidate' && flag === '--addon-id';
    if ((!flags.includes(flag) && !selectTarget) || values.has(flag) || !argv[i + 1] || argv[i + 1].startsWith('--')) fail('ADDON_PUBLISH_ARGUMENTS_INVALID');
    values.set(flag, argv[++i]);
  }
  if (flags.some(flag => !values.has(flag)) || command === 'sign' && !stdin) fail('ADDON_PUBLISH_ARGUMENTS_INVALID');
  for (const flag of ['--source', '--output', '--notes-file', '--input', '--keystore', '--trust', '--existing-trust', '--public-trust']) {
    if (values.has(flag) && !path.isAbsolute(values.get(flag))) fail('ADDON_PUBLISH_ABSOLUTE_PATH_REQUIRED');
  }
  return { command, values };
}
export async function runAddonReleaseCli(argv, input = process.stdin) {
  const { command, values: v } = parseAddonReleaseArguments(argv);
  if (command === 'trust-candidate') return prepareAddonTrustCandidate({ addonId: v.get('--addon-id'), existingTrustFile: v.get('--existing-trust'),
    expectedExistingSha256: v.get('--existing-trust-sha256'), publicTrustFile: v.get('--public-trust'),
    expectedPublicSha256: v.get('--public-trust-sha256'), outputFile: v.get('--output') });
  if (command === 'prepare') {
    if (!/^[1-9][0-9]*$/.test(v.get('--sequence'))) fail('ADDON_PUBLISH_SEQUENCE_INVALID');
    const state = await fs.lstat(v.get('--notes-file'));
    if (!state.isFile() || state.isSymbolicLink() || state.nlink !== 1 || state.size > 65536) fail('ADDON_PUBLISH_NOTES_INVALID');
    return prepareAddonSigningInput({ sourceRoot: v.get('--source'), outputDirectory: v.get('--output'),
      addonId: v.get('--addon-id'), minimumCoreVersion: v.get('--minimum-core-version'),
      releaseSequence: Number(v.get('--sequence')), releaseNotes: await fs.readFile(v.get('--notes-file'), 'utf8') });
  }
  let masterPassword = await readMasterKeyFromStdin(input);
  try {
    return await signAddonRelease({ inputDirectory: v.get('--input'), expectedInputSha256: v.get('--input-sha256'),
      keyStore: v.get('--keystore'), masterPassword, trustFile: v.get('--trust'), expectedTrustSha256: v.get('--trust-sha256'), coreVersion: v.get('--core-version') });
  } finally { masterPassword = null; }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runAddonReleaseCli(process.argv.slice(2)).then(result => process.stdout.write(JSON.stringify({ ok: true, ...result }) + '\n'))
    .catch(error => { process.stderr.write(JSON.stringify({ ok: false, code: error.code || 'ADDON_PUBLISH_FAILED' }) + '\n'); process.exitCode = 1; });
}
