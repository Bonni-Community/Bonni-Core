"""Private host transaction primitives. No database or application import.

Plans and classifications are inputs only after the original protected Core
has verified the release intent which binds their exact bytes. This module
never creates a release signature, changes a business owner/mode, or admits
an operator supplied success flag.
"""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import time

BASE = Path('/opt/bonni-core/verein/maintenance/upgrade-20261230')
COMMAND_ROLE = {'verify': None, 'rehearse': 'rehearsal', 'prepare-seal': 'rehearsal',
                'seal': 'rehearsal', 'recover-rehearsal': 'rehearsal',
                'promote': 'promote', 'recover': 'promote'}
SHA = re.compile(r'[a-f0-9]{64}')
OP = re.compile(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}')
ROOT_UID = 0
FOREST_ROOTS = {'storage':'/var/lib/bonni/product/storage','runtime':'/var/lib/bonni/runtime',
                'modules':'/opt/bonni/core/modules','licenses':'/var/lib/bonni/licenses'}

def need(condition, reason):
    if not condition: raise RuntimeError(reason)

def canonical(value):
    # Match the original Core's JSON.stringify/Object.keys().sort() exactly.
    # Filesystem and kernel profiles use safe integers; lossy numeric inputs
    # and invalid Unicode cannot become a cross-language signing digest.
    def ordered(item):
        if isinstance(item,dict):
            need(all(isinstance(key,str) for key in item),'STRING_JSON_KEYS_REQUIRED')
            return {key:ordered(item[key]) for key in sorted(item,key=lambda s:s.encode('utf-16-be'))}
        if isinstance(item,list):return [ordered(value) for value in item]
        if type(item) is int:need(abs(item)<=9007199254740991,'UNSAFE_JSON_INTEGER_DENIED')
        elif isinstance(item,float):need(False,'NONINTEGER_PROFILE_NUMBER_DENIED')
        elif item is not None and not isinstance(item,(str,bool)):need(False,'UNSUPPORTED_CANONICAL_JSON_TYPE')
        return item
    return json.dumps(ordered(value),ensure_ascii=False,separators=(',', ':'),allow_nan=False).encode()

def digest(value):
    return hashlib.sha256(value if isinstance(value, bytes) else canonical(value)).hexdigest()

def sha(value):
    return isinstance(value, str) and SHA.fullmatch(value) is not None

def exact(value, fields, reason):
    need(isinstance(value, dict) and set(value) == set(fields), reason)

def parse_json(raw):
    def pairs(items):
        value={}
        for key,item in items:
            need(key not in value, 'DUPLICATE_JSON_FIELD')
            value[key]=item
        return value
    return json.loads(raw, object_pairs_hook=pairs,
                      parse_constant=lambda value: need(False,'NONFINITE_JSON_DENIED'))

def select_profile(plan, operation, command):
    exact(plan, ['schema','environment','operationId','profiles'], 'EXACT_ROLE_SEPARATED_PLAN_REQUIRED')
    need(plan['schema']=='bonni.verein-private-supervisor-plan/v2' and
         plan['environment']=='verein' and OP.fullmatch(operation or '') and
         plan['operationId']==operation, 'OWN_VEREIN_SIGNED_PLAN_REQUIRED')
    exact(plan['profiles'], ['rehearsal','promote'], 'BOTH_DISTINCT_ROLE_PROFILES_REQUIRED')
    a,b=plan['profiles']['rehearsal'],plan['profiles']['promote']
    need(isinstance(a,dict) and isinstance(b,dict) and a.get('role')=='clone' and b.get('role')=='live',
         'ROLE_PROFILE_ORDER_REQUIRED')
    for role,profile in (('rehearsal',a),('promote',b)):
        need(profile.get('environment')=='verein' and profile.get('operationId')==operation,
             'CROSS_OPERATION_PROFILE_DENIED')
        need(profile.get('target',{}).get('containerId')!=profile.get('database',{}).get('containerId'),
             'DISTINCT_DATABASE_AND_MUTATOR_REQUIRED')
    clone_ids={a.get(k,{}).get('containerId') for k in ('target','database')}
    live_ids={b.get(k,{}).get('containerId') for k in ('target','database')}
    need(None not in clone_ids|live_ids and not clone_ids.intersection(live_ids),
         'REHEARSAL_PROFILE_CANNOT_ADMIT_PROMOTION')
    need(a.get('target',{}).get('imageId')==b.get('target',{}).get('imageId')
         and a.get('database',{}).get('imageId')==b.get('database',{}).get('imageId'),
         'SAME_RELEASE_AND_DATABASE_TOOLCHAIN_REQUIRED')
    need(a.get('network',{}).get('id')!=b.get('network',{}).get('id'),
         'DISTINCT_ROLE_NETWORKS_REQUIRED')
    role=COMMAND_ROLE.get(command)
    need(role is not None, 'FIXED_ROLE_COMMAND_REQUIRED')
    return role,plan['profiles'][role],digest(plan)

def metadata(path):
    s=path.lstat()
    attrs={name:base64.b64encode(os.getxattr(path,name,follow_symlinks=False)).decode()
           for name in sorted(os.listxattr(path,follow_symlinks=False))}
    return {'uid':s.st_uid,'gid':s.st_gid,'mode':stat.S_IMODE(s.st_mode),
            'xattrsSha256':digest(attrs)}

def safe_relative(value):
    need(isinstance(value,str) and value and not value.startswith('/') and '\\' not in value
         and all(p not in ('','.','..') for p in value.split('/')) and
         not any(ord(c)<32 or ord(c)==127 for c in value), 'PLAIN_RELATIVE_COHORT_PATH_REQUIRED')
    return value

def file_inventory(root):
    """Record every name and lstat; never follow a link or disclose contents."""
    root=Path(root)
    need(root.is_absolute() and root.resolve()==root and root.is_dir(), 'PLAIN_INVENTORY_ROOT_REQUIRED')
    rows=[];names={};links={}
    def visit(path,relative):
        state=path.lstat();row={'path':relative,**metadata(path)}
        if stat.S_ISDIR(state.st_mode):
            row.update(kind='directory')
        elif stat.S_ISREG(state.st_mode):
            fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
            try:
                before=os.fstat(fd);h=hashlib.sha256();size=0
                need((state.st_dev,state.st_ino,state.st_size,state.st_mtime_ns,state.st_ctime_ns)==
                     (before.st_dev,before.st_ino,before.st_size,before.st_mtime_ns,before.st_ctime_ns),
                     'SOURCE_FILE_REPLACED_BEFORE_CAPTURE')
                while True:
                    block=os.read(fd,65536)
                    if not block:break
                    size+=len(block);h.update(block)
                after=os.fstat(fd)
                need((before.st_dev,before.st_ino,before.st_size,before.st_mtime_ns,before.st_ctime_ns)==
                     (after.st_dev,after.st_ino,after.st_size,after.st_mtime_ns,after.st_ctime_ns) and
                     size==before.st_size,'SOURCE_FILE_CHANGED_DURING_CAPTURE')
                key=(state.st_dev,state.st_ino);names[key]=names.get(key,0)+1;links[key]=state.st_nlink
                final=path.lstat()
                need((before.st_dev,before.st_ino,before.st_size,before.st_mtime_ns,before.st_ctime_ns)==
                     (final.st_dev,final.st_ino,final.st_size,final.st_mtime_ns,final.st_ctime_ns),
                     'SOURCE_FILE_REPLACED_DURING_CAPTURE')
                row.update(kind='file',bytes=size,sha256=h.hexdigest())
            finally:os.close(fd)
        elif stat.S_ISLNK(state.st_mode):
            row.update(kind='symlink',target=os.readlink(path))
        else:need(False,'SPECIAL_USER_FILE_DENIED')
        rows.append(row);need(len(rows)<=250000,'FILE_PROFILE_ENTRY_LIMIT')
        if row['kind']=='directory':
            for name in sorted(os.listdir(path),key=lambda s:s.encode('utf-16-be')):
                visit(path/name,name if relative=='.' else relative+'/'+name)
        after=path.lstat()
        need((state.st_dev,state.st_ino,state.st_uid,state.st_gid,state.st_mode,state.st_mtime_ns,state.st_ctime_ns)==
             (after.st_dev,after.st_ino,after.st_uid,after.st_gid,after.st_mode,after.st_mtime_ns,after.st_ctime_ns),
             'SOURCE_DIRECTORY_LINK_OR_METADATA_CHANGED_DURING_CAPTURE')
    visit(root,'.')
    need(all(names[key]==count for key,count in links.items()),'SOURCE_HARDLINK_OUTSIDE_PROFILE')
    return rows

def validate_file_profile(profile,observed):
    exact(profile,['schema','environment','operationId','sourceInventorySha256','entries'],
          'EXACT_SIGNED_FILE_PROFILE_REQUIRED')
    need(profile['schema']=='bonni.verein-user-file-profile/v1' and profile['environment']=='verein'
         and OP.fullmatch(profile['operationId'] or '') and
         profile['sourceInventorySha256']==digest(observed),'SIGNED_COMPLETE_FILE_INVENTORY_REQUIRED')
    need(isinstance(profile['entries'],list),'COMPLETE_FILE_CLASSIFICATION_REQUIRED')
    actual={row['path']:row for row in observed};seen=set()
    for row in profile['entries']:
        exact(row,['path','classification','targetPath','programPackage'], 'EXACT_FILE_CLASSIFICATION_REQUIRED')
        name=row['path'];need(name in actual and name not in seen,'UNKNOWN_OR_DUPLICATE_CLASSIFICATION')
        seen.add(name)
        need(row['classification'] in ('data','program'),'NO_DISCARD_OR_DEFAULT_CLASSIFICATION')
        if name!='.':safe_relative(name)
        if row['classification']=='data':
            need(row['programPackage'] is None and row['targetPath']==name,'DATA_RENAME_OR_PACKAGE_SUBSTITUTION_DENIED')
            if actual[name]['kind']=='symlink':
                target=actual[name]['target']
                need(not target.startswith('/') and '..' not in PurePosixPath(target).parts,
                     'DATA_SYMLINK_ESCAPES_APPROVED_ROOT')
        else:
            safe_relative(row['targetPath'])
            need(row['programPackage'] in ('CORE','STUEBERLAPP','HUB','NETWORK','MESSENGER'),
                 'FIXED_PROGRAM_PACKAGE_REQUIRED')
            need(name!='.' and name.split('/')[0] in ('runtime','modules','extensions'),
                 'PROGRAM_CLASSIFICATION_OUTSIDE_FIXED_PROGRAM_ROOTS')
            need('licenses' not in PurePosixPath(name).parts,'LICENSES_ALWAYS_PRESERVED_USER_DATA')
    need(seen==set(actual),'UNCLASSIFIED_SOURCE_ENTRY_DENIED')
    return digest(profile)

def assert_preserved_user_files(profile,before,after):
    validate_file_profile(profile,before)
    current={row['path']:row for row in after}
    for binding in profile['entries']:
        if binding['classification']=='data':
            source=next(row for row in before if row['path']==binding['path'])
            need(current.get(binding['targetPath'])==source,'USER_DATA_OR_CREDENTIAL_METADATA_CHANGED')

def capture_forest(roots):
    need(isinstance(roots,list) and len(roots)==len(FOREST_ROOTS),'COMPLETE_FIXED_FOREST_ROOTS_REQUIRED')
    by_role={}
    for row in roots:
        exact(row,['role','path'],'EXACT_FOREST_ROOT_BINDING_REQUIRED')
        need(row['role'] in FOREST_ROOTS and row['role'] not in by_role,'UNIQUE_FIXED_FOREST_ROLE_REQUIRED')
        path=Path(row['path']);need(path.is_absolute() and path.resolve()==path,'PLAIN_FOREST_PHYSICAL_ROOT_REQUIRED')
        by_role[row['role']]=path
    need(len(set(by_role.values()))==len(by_role),'FOREST_ROOT_ALIAS_DENIED')
    result=[]
    for role,root in sorted(by_role.items()):
        descendants=[p for p in by_role.values() if p!=root and p.is_relative_to(root)]
        for row in file_inventory(root):
            physical=root if row['path']=='.' else root/row['path']
            if any(physical==nested or physical.is_relative_to(nested) for nested in descendants):continue
            result.append({'role':role,**row})
    return result

def validate_forest_profile(profile,observed):
    exact(profile,['schema','environment','operationId','sourceInventorySha256','roots','entries'],
          'EXACT_SIGNED_FOREST_PROFILE_REQUIRED')
    need(profile['schema']=='bonni.verein-user-file-profile/v2' and profile['environment']=='verein'
         and OP.fullmatch(profile['operationId'] or '') and profile['sourceInventorySha256']==digest(observed),
         'SIGNED_COMPLETE_FOREST_INVENTORY_REQUIRED')
    need(isinstance(profile['roots'],list) and len(profile['roots'])==4,'COMPLETE_FIXED_FOREST_ROOTS_REQUIRED')
    roots={}
    for root in profile['roots']:
        exact(root,['role','path'],'EXACT_FOREST_ROOT_BINDING_REQUIRED')
        need(root['role'] in FOREST_ROOTS and root['role'] not in roots and
             root['path']==FOREST_ROOTS[root['role']],'FIXED_CORE_CONTAINER_FOREST_ROOT_REQUIRED')
        roots[root['role']]=root['path']
    actual={(row['role'],row['path']):row for row in observed};seen=set()
    need(len(actual)==len(observed),'FOREST_OBSERVATION_ALIAS_DENIED')
    for row in profile['entries']:
        exact(row,['role','path','classification','targetPath','programPackage'],'EXACT_FOREST_CLASSIFICATION_REQUIRED')
        key=(row['role'],row['path']);need(key in actual and key not in seen,'UNKNOWN_OR_DUPLICATE_FOREST_CLASSIFICATION')
        seen.add(key)
        need(row['classification'] in ('data','program'),'NO_DISCARD_OR_DEFAULT_CLASSIFICATION')
        if row['path']!='.':safe_relative(row['path'])
        need(row['targetPath']==row['path'],'USER_FILE_PATH_TRANSLATION_DENIED')
        if row['classification']=='data':
            need(row['programPackage'] is None,'USER_DATA_CANNOT_ACQUIRE_PROGRAM_AUTHORITY')
            if actual[key]['kind']=='symlink':
                link=actual[key]['target']
                need(not link.startswith('/') and '..' not in PurePosixPath(link).parts,'DATA_SYMLINK_ESCAPES_APPROVED_ROOT')
        else:
            need(row['role']!='licenses' and 'licenses' not in PurePosixPath(row['path']).parts,
                 'LICENSES_ALWAYS_PRESERVED_USER_DATA')
            prefixes={'CORE':('backend','node_modules'), 'STUEBERLAPP':('app/stueberlapp','apps/stueberlapp'),
                      'HUB':('addons/hub',),'NETWORK':('addons/bonni-network',),'MESSENGER':('addons/messenger',)}
            candidates=prefixes.get(row['programPackage'],())
            allowed=row['role']=='modules' and any(row['path']==p or row['path'].startswith(p+'/') for p in candidates)
            allowed=allowed or row['role']=='runtime' and row['programPackage']=='CORE' and row['path'] in (
                'start.mts','installer-helper.mts','run-system/start.mjs','run-system/start.mts')
            need(allowed,'PROGRAM_CLASSIFICATION_OUTSIDE_FIXED_PACKAGE_PATHS')
    need(seen==set(actual),'UNCLASSIFIED_FOREST_ENTRY_DENIED')
    return digest(profile)

def assert_preserved_forest(profile,before,after):
    validate_forest_profile(profile,before)
    current={(row['role'],row['path']):row for row in after}
    original={(row['role'],row['path']):row for row in before}
    for binding in profile['entries']:
        key=(binding['role'],binding['path'])
        if binding['classification']=='data':
            need(current.get(key)==original[key],'USER_DATA_OR_CREDENTIAL_METADATA_CHANGED')

def user_data_projection(profile,source):
    validate_forest_profile(profile,source)
    rows={(row['role'],row['path']):row for row in source}
    return [rows[(entry['role'],entry['path'])] for entry in profile['entries'] if entry['classification']=='data']

class Journal:
    """Root-only fsynced write-ahead chain; interrupted commands require recovery."""
    FIELDS=('sequence','operationId','phase','command','role','intentSha256','supervisorPlanSha256',
            'profileSha256','evidenceSha256','previousSha256','sha256')
    PHASES={'command-started','command-completed','command-failed','rehearsal-sealed'}
    def __init__(self,path,operation,intent_sha,plan_sha,profile_sha,role):
        self.path=Path(path);self.operation=operation;self.intent=intent_sha;self.plan=plan_sha
        self.profile=profile_sha;self.role=role
        need(OP.fullmatch(operation or '') and all(sha(s) for s in (intent_sha,plan_sha,profile_sha))
             and role in ('rehearsal','promote'),'BOUND_JOURNAL_IDENTITY_REQUIRED')
    def _open(self):
        parent=self.path.parent;s=parent.lstat()
        need(parent.resolve()==parent and stat.S_ISDIR(s.st_mode) and s.st_uid==ROOT_UID
             and stat.S_IMODE(s.st_mode)==0o700,'ROOT_PRIVATE_JOURNAL_DIRECTORY_REQUIRED')
        fd=os.open(self.path,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
        try:
            state=os.fstat(fd)
            need(stat.S_ISREG(state.st_mode) and state.st_uid==ROOT_UID and state.st_nlink==1
                 and stat.S_IMODE(state.st_mode)==0o600,'ROOT_0600_SINGLE_JOURNAL_REQUIRED')
            fcntl.flock(fd,fcntl.LOCK_EX);return fd
        except BaseException:
            os.close(fd);raise
    def _read(self,fd):
        os.lseek(fd,0,os.SEEK_SET);raw=b''
        while True:
            block=os.read(fd,65536)
            if not block:break
            raw+=block;need(len(raw)<=16777216,'JOURNAL_SIZE_LIMIT')
        need(not raw or raw.endswith(b'\n'),'TORN_JOURNAL_REQUIRES_ROOT_RECOVERY')
        rows=[];previous='0'*64
        for line in raw.splitlines():
            row=parse_json(line);exact(row,self.FIELDS,'EXACT_JOURNAL_RECORD_REQUIRED')
            need(canonical(row)==line and row['sequence']==len(rows)+1 and row['previousSha256']==previous,
                 'JOURNAL_CHAIN_OR_SEQUENCE_CHANGED')
            need((row['operationId'],row['role'],row['intentSha256'],row['supervisorPlanSha256'],row['profileSha256'])==
                 (self.operation,self.role,self.intent,self.plan,self.profile),'JOURNAL_CROSS_OPERATION_REPLAY_DENIED')
            need(row['phase'] in self.PHASES and COMMAND_ROLE.get(row['command'])==self.role
                 and sha(row['evidenceSha256']),'JOURNAL_PHASE_OR_ROLE_INVALID')
            unsigned={k:v for k,v in row.items() if k!='sha256'}
            need(row['sha256']==digest(unsigned),'JOURNAL_RECORD_CHANGED')
            previous=row['sha256'];rows.append(row)
        return rows
    def read(self):
        fd=self._open()
        try:return self._read(fd)
        finally:os.close(fd)
    def append(self,phase,command,evidence):
        need(phase in self.PHASES and COMMAND_ROLE.get(command)==self.role and sha(evidence),
             'FIXED_JOURNAL_PHASE_COMMAND_REQUIRED')
        fd=self._open()
        try:
            rows=self._read(fd)
            if phase=='command-started':
                if rows and rows[-1]['phase'] in ('command-started','command-failed'):
                    need(command in ('recover','recover-rehearsal'),
                         'INTERRUPTED_COMMAND_REQUIRES_ORIGINAL_RESTORE')
            elif phase in ('command-completed','command-failed'):
                need(rows and rows[-1]['phase']=='command-started' and rows[-1]['command']==command,
                     'JOURNAL_COMMAND_NOT_STARTED_OR_ALREADY_COMPLETED')
            else:
                need(rows and rows[-1]['phase']=='command-completed' and command=='seal'
                     and rows[-1]['command']=='seal' and self.role=='rehearsal',
                     'GENUINE_SEAL_COMMAND_REQUIRED')
            row={'sequence':len(rows)+1,'operationId':self.operation,'phase':phase,'command':command,
                 'role':self.role,'intentSha256':self.intent,'supervisorPlanSha256':self.plan,
                 'profileSha256':self.profile,'evidenceSha256':evidence,
                 'previousSha256':rows[-1]['sha256'] if rows else '0'*64}
            row['sha256']=digest(row);data=canonical(row)+b'\n';os.lseek(fd,0,os.SEEK_END)
            while data:
                count=os.write(fd,data);need(count>0,'JOURNAL_SHORT_WRITE');data=data[count:]
            os.fsync(fd)
            d=os.open(self.path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_CLOEXEC)
            try:os.fsync(d)
            finally:os.close(d)
            return row
        finally:os.close(fd)

def validate_core_result(value,command,operation,role,intent_sha,plan_sha,profile_sha):
    exact(value,['schema','operationId','environment','command','role','intentSha256',
                 'supervisorPlanSha256','profileSha256','coreIntegritySha256','evidence'],
          'EXACT_ORIGINAL_CORE_RESULT_REQUIRED')
    need(value['schema']=='bonni.verein-supervised-command-result/v1' and
         (value['operationId'],value['environment'],value['command'],value['role'],value['intentSha256'],
          value['supervisorPlanSha256'],value['profileSha256'])==
         (operation,'verein',command,role,intent_sha,plan_sha,profile_sha)
         and sha(value['coreIntegritySha256']) and isinstance(value['evidence'],dict)
         and value['evidence'] and all(sha(v) for v in value['evidence'].values()),
         'CORE_RESULT_IDENTITY_OR_EVIDENCE_CHANGED')
    return digest(value)

def completed_rehearsal_seal(journal,core_result):
    validate_core_result(core_result,'seal',journal.operation,journal.role,
                         journal.intent,journal.plan,journal.profile)
    rows=journal.read()
    need(journal.role=='rehearsal' and rows and rows[-1]['phase']=='command-completed'
         and rows[-1]['command']=='seal','COMPLETED_REHEARSAL_JOURNAL_REQUIRED')
    evidence=core_result['evidence']
    required={'originalRowsSha256','preservedOriginalRowsSha256','originalFilesSha256',
              'preservedUserFilesSha256','originalCredentialsSha256','restoredCredentialsSha256',
              'sourceCatalogueSha256','restoredCatalogueSha256','nativeRestoreReceiptSha256',
              'oldRuntimeReceiptSha256','sourceAbsentTablesSha256','publicTablePassthroughSha256'}
    need(set(evidence)==required and all(sha(v) for v in evidence.values()),'FULL_RESTORE_REHEARSAL_EVIDENCE_REQUIRED')
    need(evidence['originalRowsSha256']==evidence['preservedOriginalRowsSha256'] and
         evidence['originalFilesSha256']==evidence['preservedUserFilesSha256'] and
         evidence['originalCredentialsSha256']==evidence['restoredCredentialsSha256'] and
         evidence['sourceCatalogueSha256']==evidence['restoredCatalogueSha256'],
         'ORIGINAL_DATA_CREDENTIALS_AND_ROLLBACK_NOT_PRESERVED')
    need(rows[-1]['evidenceSha256']==digest(core_result),'JOURNAL_DOES_NOT_BIND_ORIGINAL_CORE_RESULT')
    return {'schema':'bonni.verein-private-rehearsal-seal/v1','operationId':journal.operation,
            'environment':'verein','intentSha256':journal.intent,'supervisorPlanSha256':journal.plan,
            'profileSha256':journal.profile,'journalHeadSha256':rows[-1]['sha256'],
            'journalSequence':len(rows),'coreResultSha256':digest(core_result),'evidence':evidence}

def validate_rehearsal_seal(seal,journal):
    exact(seal,['schema','operationId','environment','intentSha256','supervisorPlanSha256','profileSha256',
                'journalHeadSha256','journalSequence','coreResultSha256','evidence'], 'EXACT_HOST_REHEARSAL_SEAL_REQUIRED')
    need(seal['schema']=='bonni.verein-private-rehearsal-seal/v1' and seal['environment']=='verein'
         and journal.role=='rehearsal' and seal['operationId']==journal.operation
         and seal['intentSha256']==journal.intent and seal['supervisorPlanSha256']==journal.plan
         and seal['profileSha256']==journal.profile,'CROSS_ROLE_OR_OPERATION_SEAL_DENIED')
    rows=journal.read();number=seal['journalSequence']
    need(type(number) is int and 1<=number<=len(rows),'ACTUAL_SEALED_REHEARSAL_JOURNAL_REQUIRED')
    row=rows[number-1]
    need(row['phase']=='command-completed' and row['command']=='seal'
         and row['sha256']==seal['journalHeadSha256'] and row['evidenceSha256']==seal['coreResultSha256'],
         'REHEARSAL_SEAL_DOES_NOT_MATCH_PRIVATE_JOURNAL')
    need(rows[-1]['phase']=='command-completed' and rows[-1]['command']=='seal',
         'NO_PROMOTION_AFTER_INCOMPLETE_REHEARSAL_PHASE')
    return digest(seal)
