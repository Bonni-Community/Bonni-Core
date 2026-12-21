import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { Transfer } from './transfer.mjs';
import { check, checkTarget, sha256, json, repo, workflow, requestSignature, loadBundle, finishManifest, receipt } from './protocol.mjs';

async function main(mode, e) {
  check(e.GITHUB_REPOSITORY === repo && e.GITHUB_REF === 'refs/heads/main'
    && e.GITHUB_WORKFLOW_REF === repo + '/.github/workflows/' + workflow + '@refs/heads/main'
    && e.GITHUB_EVENT_NAME === 'workflow_dispatch' && e.GITHUB_RUN_ATTEMPT === '1', 'UNEXPECTED_CONTEXT');
  const input = JSON.parse(e.REQUEST);
  const target = checkTarget({ uuid: input.job_id, transferId: Number(input.transfer_id),
    version: input.version, sourceSha256: input.asset_sha256, modulesSha256: input.modules_sha256 || null, revision: e.GITHUB_SHA });
  const { transferId: id, uuid } = target;
  const name = input.build_secret;
  check(/^[1-9]\d*$/.test(input.transfer_id) && /^BONNI_BUILD_[A-F0-9]{48}$/.test(name), 'INVALID_DISPATCH');
  if (mode === 'plan') return appendFile(e.GITHUB_OUTPUT, 'secret_name=' + name + '\n');
  const run = Number(e.GITHUB_RUN_ID);
  const bundle = loadBundle(e.BUILD_SIGNING_BUNDLE, target, name);
  const api = new Transfer(e.GH_TOKEN);
  const put = (file, bytes) => api.upload(id, uuid, file, bytes);
  const get = (file, limit) => api.download(id, uuid, file, limit);
  const save = (path, data) => writeFile(path, data, { mode: 0o600, flag: 'wx' });
  if (mode === 'receive') {
    for (const [file, hash, limitMiB] of [['source.zip', target.sourceSha256, 200], ['modules.zip', target.modulesSha256, 32]]) {
      if (!hash) continue;
      const bytes = await get(file, limitMiB * 1048576);
      check(sha256(bytes) === hash, 'SOURCE_MISMATCH');
      await save(file, bytes);
    }
    await save('version.txt', target.version);
    return;
  }
  const bytes = await readFile('pending.json');
  check(bytes.length <= 32 * 1048576, 'INVENTORY_LIMIT');
  const payload = JSON.parse(bytes);
  const request = requestSignature(target, run, payload, bundle);
  if (mode === 'confirm') {
    await put('request.json', json(request));
    for (let i = 0; i < 100; i++) {
      if (await api.find(id, uuid, 'signature.json')) {
        const approval = JSON.parse(await get('signature.json', 1024));
        const manifest = finishManifest(payload, approval);
        await mkdir('signed-context');
        await save('signed-context/CORE-INTEGRITY.json', json(manifest));
        return;
      }
      await pause(9000);
    }
    throw Object.assign(new Error(), {code:'SIGNER_TIMEOUT'});
  }
  check(mode === 'deliver', 'INVALID_PHASE');
  const approval = JSON.parse(await get('signature.json', 1024));
  const signed = finishManifest(payload, approval);
  check(json(signed).equals(await readFile('signed-context/CORE-INTEGRITY.json')), 'MANIFEST_CHANGED');
  const image = await readFile('image.tar.gz');
  const imageID = (await readFile('image.id', 'utf8')).trim();
  check(/^sha256:[0-9a-f]{64}$/.test(imageID), 'IMAGE_ID');
  const document = receipt(target, run, request, approval, sha256(image), imageID, bundle);
  await put('image.tar.gz', image);
  await put('result.json', json(document));
}

try { await main(process.argv[2], process.env); }
catch (error) {
  // Keep the secret and all source contents out of public workflow logs.
  console.error(/^[A-Z_0-9]{1,60}$/.test(error?.code) ? error.code : 'BONNI_BUILD_FAILED');
  process.exitCode = 1;
}
