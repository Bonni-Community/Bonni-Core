const HASH=/^[a-f0-9]{64}$/,UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fail=()=>{throw new Error('CUTOVER_COHORT_BINDING_INVALID');};
export function validateCutoverCohort(manifest){
  if(manifest.cohort===undefined){if(manifest.restoreTopology!==undefined||manifest.capture!==undefined)fail();return null;}
  const c=manifest.cohort,t=manifest.restoreTopology,p=manifest.capture;
  if(!c||Object.keys(c).some(k=>!['schemaVersion','relativeRoot','manifestSha256','sourceSha256','profileSha256','programSha256','sourceImageId'].includes(k))||c.schemaVersion!==1||c.relativeRoot!=='cohort'
    ||![c.manifestSha256,c.sourceSha256,c.profileSha256,c.programSha256].every(x=>HASH.test(x||''))||!/^sha256:[a-f0-9]{64}$/.test(c.sourceImageId||''))fail();
  if(!p||Object.keys(p).some(k=>!['opId','planHash','profileSha256'].includes(k))||!UUID.test(p.opId||'')||!HASH.test(p.planHash||'')||p.profileSha256!==c.profileSha256)fail();
  if(!t||Object.keys(t).some(k=>!['schemaVersion','profileSha256','physicalDatabases'].includes(k))||t.schemaVersion!==1||t.profileSha256!==c.profileSha256||!Array.isArray(t.physicalDatabases)||!t.physicalDatabases.length||t.physicalDatabases.length>128)fail();
  const keys=new Set();for(const target of t.physicalDatabases){
    if(!target||Object.keys(target).some(k=>!['key','clusterKey','database','domains','bindings','dumpPath','dumpSha256','dumpSizeBytes','sourceClusterId','sourceDatabaseOid'].includes(k))||!/^[a-z][a-z0-9_-]{0,62}$/.test(target.key||'')||keys.has(target.key)
      ||typeof target.database!=='string'||!target.database||target.dumpPath!==`database/physical/${target.key}.dump`||!HASH.test(target.dumpSha256||'')||!Number.isSafeInteger(target.dumpSizeBytes)||target.dumpSizeBytes<1||!/^\d+$/.test(target.sourceClusterId||'')||!Number.isSafeInteger(target.sourceDatabaseOid)
      ||!Array.isArray(target.domains)||!target.domains.length||target.domains.some(d=>!/^[a-z][a-z0-9_]{0,40}$/.test(d))||!Array.isArray(target.bindings)||!target.bindings.length)fail();
    keys.add(target.key);for(const b of target.bindings)if(!b||Object.keys(b).some(k=>!['domain','target','schema','role'].includes(k))||!['normal','redundant','local'].includes(b.target)||!target.domains.includes(b.schema)||typeof b.domain!=='string'||typeof b.role!=='string')fail();
  }
  const core=t.physicalDatabases.find(t=>t.bindings.some(b=>b.domain==='core'&&b.target==='normal'));
  const legacy=manifest.files?.find(f=>f.path==='database/database.dump'),physical=manifest.files?.find(f=>f.path==='cohort/'+core?.dumpPath);
  if(!core||!legacy||legacy.sha256!==core.dumpSha256||legacy.sizeBytes!==core.dumpSizeBytes||!physical||physical.sha256!==legacy.sha256||physical.sizeBytes!==legacy.sizeBytes)fail();
  if(manifest.files?.find(f=>f.path==='cohort/manifest.json')?.sha256!==c.manifestSha256||manifest.files?.find(f=>f.path==='cohort-source.json')?.sha256!==c.sourceSha256)fail();
  return c;
}
