import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {extractAcceptanceTar,validatePrepareInput} from '../deploy/core-x/update/acceptance/prepare.mjs';
const root='/opt/bonni-managed-core-x-acceptance';
function fixture(name='nested/payload.txt',type='0',body=Buffer.from('data')){
 const header=Buffer.alloc(512),write=(offset,value)=>header.write(value,offset,'utf8');
 write(0,name);write(100,'0000644\0');write(108,'0000000\0');write(116,'0000000\0');write(124,body.length.toString(8).padStart(11,'0')+'\0');write(136,'00000000000\0');header.fill(32,148,156);write(156,type);write(257,'ustar\0');write(263,'00');
 const checksum=header.reduce((sum,value)=>sum+value,0);write(148,checksum.toString(8).padStart(6,'0')+'\0 ');
 return Buffer.concat([header,body,Buffer.alloc((512-body.length%512)%512),Buffer.alloc(1024)]);
}
test('frozen USTAR keeps actual nested file bytes and executable boundary',async()=>{
 const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'bonni-acceptance-tar-'));const originalMask=process.umask(0o077);
 try{const result=await extractAcceptanceTar(fixture(),temporary+'/output');assert.deepEqual(result,{files:1,totalBytes:4});assert.equal(await fs.readFile(temporary+'/output/nested/payload.txt','utf8'),'data');assert.equal((await fs.stat(temporary+'/output/nested/payload.txt')).mode&0o777,0o644);assert.equal((await fs.stat(temporary+'/output/nested')).mode&0o777,0o755);}finally{process.umask(originalMask);await fs.rm(temporary,{recursive:true,force:true});}
});
for(const name of ['../escape.txt','/absolute.txt','nested/../escape.txt','nested//file.txt','nested\\file.txt'])test('USTAR rejects escaping or ambiguous path '+JSON.stringify(name),async()=>{
 const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'bonni-acceptance-tar-'));
 try{await assert.rejects(extractAcceptanceTar(fixture(name),temporary+'/output'),{code:'MANAGED_ACCEPTANCE_TAR_PATH_INVALID'});assert.deepEqual(await fs.readdir(temporary+'/output'),[]);}finally{await fs.rm(temporary,{recursive:true,force:true});}
});
for(const type of ['1','2','x','g','5'])test('USTAR rejects non-file record '+type,async()=>{
 const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'bonni-acceptance-tar-'));
 try{await assert.rejects(extractAcceptanceTar(fixture('file',type),temporary+'/output'),{code:'MANAGED_ACCEPTANCE_TAR_INVALID'});}finally{await fs.rm(temporary,{recursive:true,force:true});}
});
test('USTAR rejects tampering before extracting a payload',async()=>{
 const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'bonni-acceptance-tar-')),bytes=fixture();bytes[20]=65;
 try{await assert.rejects(extractAcceptanceTar(bytes,temporary+'/output'),{code:'MANAGED_ACCEPTANCE_TAR_INVALID'});}finally{await fs.rm(temporary,{recursive:true,force:true});}
});
test('prepare only accepts hash-bound inputs under the fixed private root',()=>{
 const value={schema:'bonni.managed-docker-acceptance-input/v1',root,source:{path:root+'/source.tar',sha256:'1'.repeat(64)},addon:{path:root+'/addon.tar',sha256:'2'.repeat(64)},baseImages:{path:root+'/base-images.json',sha256:'3'.repeat(64)}};
 assert.equal(validatePrepareInput(value),value);
 assert.throws(()=>validatePrepareInput({...value,root:'/opt/bonni'}),{code:'MANAGED_ACCEPTANCE_INPUT_INVALID'});
 assert.throws(()=>validatePrepareInput({...value,source:{...value.source,path:'/opt/bonni/source.tar'}}),{code:'MANAGED_ACCEPTANCE_INPUT_FILE_INVALID'});
 assert.throws(()=>validatePrepareInput({...value,command:'arbitrary'}),{code:'MANAGED_ACCEPTANCE_INPUT_INVALID'});
});
