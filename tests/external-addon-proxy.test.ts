import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import http, { collectRoutes, type RequestHandler, type Router } from '@bonni/core-http';
import { runWithVerifiedRequestIdentity, getVerifiedRequestIdentity, getVerifiedRequestSessionAssurance,
  type RequestIdentity, type RequestSessionAssurance } from '../apps/backend/src/platform/auth/request-identity/request-identity-context.ts';
import { boundedJson, externalAddonDeclarationSchema, externalAddonError, externalAddonRequestSchema, moduleApiNamespace,
  type ExternalAddonRequest } from '../apps/backend/src/platform/module-manager/external-runtime/contracts.ts';
import type { ExternalAddonProxyOptions } from '../apps/backend/dist/platform/module-manager/external-runtime/proxy.js';

// Execute production proxy functions unchanged. Only authenticated Core ingress
// and erasure storage are replaced; the real portable HTTP listener is used.
const source = await readFile(new URL('../apps/backend/src/platform/module-manager/external-runtime/proxy.ts', import.meta.url), 'utf8');
const tree = ts.createSourceFile('proxy.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const names = ['externalAddonAccessAllowed', 'safeRequest', 'createExternalAddonProxy'];
const functions = names.map(name => {
  const node = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(node); return node.getText(tree).replace(/^export\s+/, '');
}).join('\n');
const compiled = ts.transpileModule(functions, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext } }).outputText;
const writer: RequestIdentity = { accountId: 'external-operator', loginName: 'operator', type: 'MEMBER', roles: [], permissions: [],
  allowedApps: [], personId: null, memberId: null, credentialRevision: 4 };
const terminal = { ...writer, type: 'TERMINAL' as const, permissions: ['module.addon-synthetic.viewer'] };
function assurance(identity: RequestIdentity): RequestSessionAssurance {
  return { accountId: identity.accountId, sessionId: 'synthetic-session', credentialRevision: identity.credentialRevision,
    mfaVerifiedAt: null, mfaProviderId: null, mfaMethod: null };
}
function fixture() {
  const stages: string[] = [], calls: ExternalAddonRequest[] = [];
  const currentUserMiddleware: RequestHandler = (req, _res, next) => {
    stages.push('current-user');
    const token = (req.get('authorization') || '').replace('Bearer ', '');
    const identity = token === 'missing' ? null : token.startsWith('terminal') ? terminal : writer;
    const session = identity && token !== 'identity-only' ? assurance(identity) : null;
    if (session && token === 'stale-revision') (session as { credentialRevision: number }).credentialRevision--;
    const permissions = token === 'admin' || token === 'terminal-admin' ? ['SYSTEM_ADMIN']
      : token === 'foreign' ? ['module.addon-foreign.viewer'] : ['module.addon-synthetic.viewer'];
    req.auth = identity ? { accountId: identity.accountId, roles: token.endsWith('admin') ? ['SYSTEM_ADMIN'] : [], permissions } : undefined;
    runWithVerifiedRequestIdentity(identity, () => setImmediate(next), session);
  };
  const requireAuth: RequestHandler = (req, res, next) => {
    stages.push('require-auth');
    if (!req.auth || !getVerifiedRequestIdentity()) return res.status(401).json({ error: 'UNAUTHORIZED' });
    next();
  };
  const bindings = { Router: http.Router, parseJson: http.json, parseText: http.text,
    currentUserMiddleware, requireAuth, getVerifiedRequestIdentity, getVerifiedRequestSessionAssurance,
    assertAccountNotErasing: async () => { stages.push('erasure'); }, boundedJson, externalAddonDeclarationSchema,
    externalAddonError, externalAddonRequestSchema, moduleApiNamespace };
  const evaluated = new Function(...Object.keys(bindings), `${compiled}\nreturn {createExternalAddonProxy,externalAddonAccessAllowed};`)(...Object.values(bindings)) as {
    createExternalAddonProxy(options: ExternalAddonProxyOptions): Router;
    externalAddonAccessAllowed: typeof import('../apps/backend/dist/platform/module-manager/external-runtime/proxy.js').externalAddonAccessAllowed;
  };
  const host = { async ready() {}, async dispose() {}, async invoke(input: ExternalAddonRequest) {
    stages.push('host'); calls.push(input);
    return { kind: 'http' as const, status: 200, contentType: input.kind === 'http' && input.contentType === 'text/plain' ? 'text/plain' as const : 'application/json' as const,
      body: input.kind === 'http' && input.contentType === 'text/plain' ? input.body! : boundedJson(input) };
  } };
  const declaration = externalAddonDeclarationSchema.parse({ contractVersion: 'bonni.external-addon/v1', routes: [
    { method: 'GET', path: '/status/:id', profile: 'viewer' }, { method: 'POST', path: '/json', profile: 'viewer', body: 'json' },
    { method: 'POST', path: '/text', profile: 'viewer', body: 'text', response: 'text' }, { method: 'GET', path: '/admin' },
  ] });
  const options = { moduleKey: 'addon.synthetic', declaration, host, allowedProfiles: ['viewer'] };
  return { ...evaluated, host, options, stages, calls };
}
test('proxy profiles cannot grant foreign permissions or terminal generic administrator rights', () => {
  const f = fixture(), auth = { accountId: writer.accountId, roles: ['SYSTEM_ADMIN'], permissions: ['SYSTEM_ADMIN'] };
  assert.equal(f.externalAddonAccessAllowed(terminal, auth, 'addon.synthetic'), false);
  assert.equal(f.externalAddonAccessAllowed(terminal, auth, 'addon.synthetic', 'viewer'), true);
  assert.equal(f.externalAddonAccessAllowed(terminal, auth, 'addon.foreign', 'viewer'), false);
  assert.equal(f.externalAddonAccessAllowed({ ...terminal, permissions: [] }, auth, 'addon.synthetic', 'viewer'), false);
  assert.equal(f.externalAddonAccessAllowed(writer, { ...auth, roles: [], permissions: ['module.addon-foreign.viewer'] }, 'addon.synthetic', 'viewer'), false);
  assert.equal(f.externalAddonAccessAllowed(writer, { ...auth, accountId: 'forged' }, 'addon.synthetic'), false);
  assert.equal(f.externalAddonAccessAllowed(null, auth, 'addon.synthetic'), false);
  assert.throws(() => f.createExternalAddonProxy({ ...f.options, allowedProfiles: [] }), { code: 'EXTERNAL_ADDON_PROFILE_UNDECLARED' });
  assert.throws(() => f.createExternalAddonProxy({ ...f.options, declaration: { ...f.options.declaration, capabilities: ['database'] } }), { code: 'EXTERNAL_ADDON_CAPABILITY_UNAVAILABLE' });
  assert.ok(collectRoutes(f.createExternalAddonProxy(f.options)).every(route => route.path.startsWith('/api/addons/synthetic/')));
});
test('proxy preserves JSON/text URLs, requires Core authorization first and serializes no headers or actor', async () => {
  const f = fixture(), surface = http();
  surface.use(f.createExternalAddonProxy(f.options));
  const app = await surface.createNestApplication();
  try {
    const get = await app.inject({ method: 'GET', url: '/api/addons/synthetic/status/member.reference?x=y', headers: {
      authorization: 'Bearer writer', cookie: 'secret=never-forward', 'x-forwarded-user': 'admin', 'x-proxy-token': 'never-forward',
    } });
    assert.equal(get.statusCode, 200, get.body); assert.equal(get.headers['cache-control'], 'no-store');
    assert.deepEqual(get.json(), { kind: 'http', method: 'GET', path: '/api/addons/synthetic/status/member.reference', params: { id: 'member.reference' }, query: { x: 'y' } });
    assert.deepEqual(f.stages.slice(0, 4), ['current-user', 'require-auth', 'erasure', 'host']);
    for (const token of ['missing', 'identity-only', 'stale-revision', 'foreign']) {
      const before = f.calls.length;
      const denied = await app.inject({ method: 'GET', url: '/api/addons/synthetic/status/one', headers: { authorization: 'Bearer ' + token } });
      assert.equal(denied.statusCode, token === 'foreign' ? 403 : 401, denied.body); assert.equal(f.calls.length, before);
    }
    assert.equal((await app.inject({ method: 'GET', url: '/api/addons/synthetic/admin', headers: { authorization: 'Bearer terminal-admin' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'GET', url: '/api/addons/synthetic/admin', headers: { authorization: 'Bearer admin' } })).statusCode, 200);
    const text = await app.inject({ method: 'POST', url: '/api/addons/synthetic/text', headers: { authorization: 'Bearer writer', 'content-type': 'text/plain' }, payload: 'native text' });
    assert.equal(text.statusCode, 200, text.body); assert.equal(text.body, 'native text'); assert.match(String(text.headers['content-type']), /^text\/plain/);
    const json = await app.inject({ method: 'POST', url: '/api/addons/synthetic/json', headers: { authorization: 'Bearer writer' }, payload: { count: 1 } });
    assert.equal(json.statusCode, 200, json.body); assert.deepEqual(json.json().body, { count: 1 });
    assert.equal((await app.inject({ method: 'GET', url: '/api/system/status', headers: { authorization: 'Bearer admin' } })).statusCode, 404);
    assert.ok(f.calls.every(call => !('authorization' in call) && !('actor' in call) && !('headers' in call)));
  } finally { await app.close(); }
});
