// Signature verification precedes arguments, credentials and mutable state.
import {CORE_INTEGRITY_RECEIPT} from '../../../dist/system/integrity/core-integrity-bootstrap.js';
import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import {prepareManagedEmergency} from '../../runtime/core-x-emergency-lib.mjs';
if(CORE_INTEGRITY_RECEIPT.root!=='/opt/bonni/core'||process.argv.length!==3||process.argv[2]!=='start'||process.env.BONNI_UPDATE_DEPLOYMENT_PROFILE!=='core-x-managed/v1'||process.env.SYSTEM_SLOT_ROLE!=='emergency'||![16,18].includes(Number(process.env.BONNI_POSTGRES_MAJOR)))throw Error('EMERGENCY_MANAGED_IDENTITY_REQUIRED');
process.umask(0o077);
const fd=await fs.open('/run/secrets/master_key',constants.O_RDONLY|constants.O_NOFOLLOW);let masterKey;
try{const s=await fd.stat();if(!s.isFile()||s.size<32||s.size>4096)throw Error('EMERGENCY_MASTER_SECRET_INVALID');const bytes=await fd.readFile();try{masterKey=bytes.toString('utf8').replace(/\r?\n$/u,'');if(masterKey.length<32||/[\0\r\n]/.test(masterKey))throw Error('EMERGENCY_MASTER_SECRET_INVALID');}finally{bytes.fill(0);}}finally{await fd.close();}
await prepareManagedEmergency({masterKey});
// This existing entry owns the Emergency AsyncLocalStorage scope and readonly
// HTTP surface. It never imports run-server's seed/scheduler/worker startup.
await import('../../../dist/system/server/redundant-server.js');
