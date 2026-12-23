import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeArchiveFile as analyze } from '../src/system/desktop/recognition/archiveRecognition.js';
import { createDocumentArchiveApi } from '../src/system/desktop/api/documentArchiveApi.js';

const id="3b1f5a46-f0a0-4b9d-9cb9-8c6824b5519a";
const priv={kind:null,revision:0,stueberl:false,kontor:false};
const file={id,type:'file',business:priv,originalName:'Rechnung.jpg'};
const original=new File(["data"],"Mietvertrag.pdf");
const state={...priv,kind:'INVOICE',revision:1,source:"helper"};
const success={ok:true,outcome:"classified",business:state,documentArchivePath:'documents/invoices'};

async function checkRecognition({f=file,post=success,expected='classified',availability={ok:true,available:true},fromServer=false,status=0}={}) {
 const calls=[],privatePage=["RECHNUNG\nRECHNUNGSNUMMER 500-555\nKundenname Geheim"];
 const result=await analyze({token:'test',file:f,original:fromServer?undefined:original},
 {request:async (url,options)=>{
   calls.push(url);
   assert.equal(options.sensitive,true);
   if(url.endsWith('/download')) {assert.equal(options.responseType,'blob');return original;}
   if(options.method==='GET')return availability;
   if(status) throw Object.assign(new Error('cannot save'),{status});
   assert.deepEqual(Object.keys(options.body),['revision','pages']);
   assert.ok(options.body.pages[0]>0 && Number.isInteger(options.body.pages[0]));
   return post;
 },readDocument:async blob=>{assert.equal(blob,original);return {pages:privatePage,partial:true}}});
 assert.equal(result.outcome,expected);
 assert.equal(calls.length,expected==='unchanged'?0:expected==='unavailable'?1:fromServer?3:2);
 if(calls.length>1)assert.deepEqual(privatePage,['']);
 if(expected==='classified')assert.deepEqual(result.business,state);
 else assert.equal(result.business,null);

}
test('Local analysis sends only features, handles ambiguity and rejects unsafe acknowledgements', async () => {
  await checkRecognition();
  await checkRecognition({fromServer:true});
  for(const f of [{},{...file,id:'evil'},{...file,business:state},{...file,business:{...priv,kind:"TILL",kontor:true}}])await checkRecognition({f,expected:"unchanged"});
  for(const availability of [null,{ok:true,available:false},{ok:true,available:1}])await checkRecognition({availability,expected:"unavailable"});
  for(const post of [{...success,documentArchivePath:'documents/receipts'},{...success,documentArchivePath:'documents/invoices/..'},{...success,business:{...state,kontor:true}},{...success,business:{...state,revision:0}},{...success,business:{...state,source:'fake'}},null])await checkRecognition({post,expected:'stale'});
  for(const outcome of ['uncertain','empty','conflict'])await checkRecognition({post:{ok:true,outcome,business:null,documentArchivePath:null},expected:outcome});
  await checkRecognition({status:409,expected:'stale'});
  await checkRecognition({status:503,expected:'failed'});
  const ctrl=new AbortController();
  await assert.rejects(analyze({token:'test',file,original,signal:ctrl.signal},{request:async()=>({ok:true,available:true}),readDocument:async()=>{ctrl.abort(); return {pages:['never']};}}),{name:'AbortError'});
  const api=createDocumentArchiveApi('token',{request:async()=>({ok:true,documentArchive:true,documentArchivePath:'documents/invoices',file:{...file,business:state}})});
  const loaded=await api.upload({file:original});
  assert.equal(loaded.file.business.source,'helper');
  assert.equal(loaded.file.originalName,file.originalName);
  for(const pages of [['text'],[2**30],[],[-1],[1,2,3,4,5]])await assert.rejects(api.recognize(id,pages));
});
