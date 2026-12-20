import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retentionHash, retentionJson, retentionDescriptor, anonymizeRetainedRow, validateRetentionDecisions, retentionApprovalBinding } from '../apps/backend/src/platform/auth/users/erasure-retention-model.js';
import { mediaRpcContract, assertMediaRpcResult } from '../apps/frontend/src/system/feature-modules/moduleMediaContracts.js';

test('retention serialization preserves deterministic hashes and typed database values', () => {
  assert.equal(retentionHash({ b: 2, a: 1 }), retentionHash({ a: 1, b: 2 }));
  assert.deepEqual(retentionJson({ at: new Date('2026-01-01T00:00:00Z'), amount: 9007199254740993n, data: Buffer.from([0,255]) }),
    { amount: { $bigint: '9007199254740993' }, at: { $date: '2026-01-01T00:00:00.000Z' }, data: { $bytes: 'AP8=' } });
  for (const invalid of [Infinity, NaN, Symbol('invalid'), () => 1]) assert.throws(() => retentionJson(invalid), /ERASURE_RETENTION_DATA_INVALID/);
});

test('retention decisions cannot delete mandatory records, duplicate choices or omit approval reasons', () => {
  const candidate = retentionDescriptor('core','Invoice',['id'],{ id:'invoice-1',total:'100.20' },'FINANCE',true);
  const now = new Date('2026-01-01T00:00:00Z');
  for (const decisions of [null,[null],[{ key:candidate.key,action:'delete' }],[{ key:candidate.key,action:'retain',reason:'short',until:'2027-01-01' }]]) {
    assert.throws(() => validateRetentionDecisions([candidate],decisions,now));
  }
  assert.throws(() => validateRetentionDecisions([candidate,candidate],[{ key:candidate.key,action:'retain' },{ key:candidate.key,action:'retain' }],now));
  const decisions = validateRetentionDecisions([candidate],[{ key:candidate.key,action:'retain',reason:'gesetzliche Aufbewahrung',until:'2027-01-01T00:00:00Z' }],now);
  assert.equal(decisions[0]?.action,'retain');
  const actor = { id:'reviewer',personId:'reviewer-person',sessionId:'session-one',revision:1 };
  assert.notEqual(retentionApprovalBinding('request',1,'scope',decisions,actor),retentionApprovalBinding('request',1,'scope',decisions,{ ...actor, sessionId:'session-two' }));
});

test('retention anonymization keeps financial values and owned relations while removing personal fields', () => {
  const result = anonymizeRetainedRow({ id:'row',accountId:'account',name:'Private name',amount:'100.20',currency:'EUR' },[
    { name:'id',type:'String',primary:true },{ name:'accountId',type:'String',relation:true },
    { name:'name',type:'String',nullable:true },{ name:'amount',type:'Decimal' },{ name:'currency',type:'String' },
  ],{ requestId:'request',accountIds:['account'],personIds:[],memberIds:[] });
  assert.deepEqual(result,{ name:null });
});

test('typed media contracts remain bound to the selected module', () => {
  const contract = { schemaVersion:'bonni.module-rpc/v1',moduleId:'app.photos',basePath:'/api/photos',routes:[] };
  assert.equal(mediaRpcContract(contract,'app.photos').moduleId,'app.photos');
  for (const input of [null,[],{ ...contract, moduleId:'other' },{ ...contract, basePath:123 },{ ...contract,routes:null }]) assert.throws(() => mediaRpcContract(input,'app.photos'));
});

test('uploads require matching receipts and rejected RPC responses never pass as successful uploads', () => {
  const expected = { id:'upload-1',sha256:'f'.repeat(64),bytes:120 };
  const payload = { schema:'bonni.media-receipt/v1',uploadId:expected.id,sha256:expected.sha256,bytes:expected.bytes };
  assert.doesNotThrow(() => assertMediaRpcResult({ ok:true,payload },expected));
  for (const input of [null,{ ok:false,payload:{ message:'' } },{ ok:true,payload:{ ...payload,uploadId:'other' } },
    { ok:true,payload:{ ...payload,sha256:'other' } },{ ok:true,payload:{ ...payload,bytes:121 } },{ ok:true,payload:{ ...payload,bytes:'120' } }]) {
    assert.throws(() => assertMediaRpcResult(input,expected));
  }
});
