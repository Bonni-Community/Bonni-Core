"""Disposable Root filesystem fixtures; no real user data, Docker or network."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
import subprocess
from unittest.mock import patch

SOURCE=Path(__file__).resolve().parents[1]/'apps/backend/scripts/runtime/verein_host_transaction.py'
spec=importlib.util.spec_from_file_location('host_transaction',SOURCE)
t=importlib.util.module_from_spec(spec);spec.loader.exec_module(t)
OP='12345678-1234-4234-8234-123456789abc'
H='a'*64

def plan():
    return {'schema':'bonni.verein-private-supervisor-plan/v2','environment':'verein','operationId':OP,
            'profiles':{role:{'environment':'verein','operationId':OP,'role':kind,
                               'target':{'containerId':str(n)*64},'database':{'containerId':str(n+1)*64},
                               'network':{'id':str(n+2)*64}}
                        for role,kind,n in [('rehearsal','clone',1),('promote','live',4)]}}

class Roles(unittest.TestCase):
    def test_hash_canonicalization_matches_actual_original_core(self):
        value={'\ue000':'private-use','😀':'emoji','count':2,'nested':{'z':True,'a':None}}
        core=SOURCE.parent/'verein-dev43-transition-contract.mjs'
        code="import {canonicalTransition} from "+json.dumps(core.as_uri())+";process.stdout.write(canonicalTransition(JSON.parse(process.argv[1])));"
        result=subprocess.run(['node','--input-type=module','-e',code,json.dumps(value)],check=True,capture_output=True)
        self.assertEqual(t.canonical(value),result.stdout)
    def test_unsafe_integer_cannot_be_rounded_into_a_signing_profile(self):
        with self.assertRaisesRegex(RuntimeError,'UNSAFE_JSON_INTEGER'):t.canonical({'inode':9007199254740992})
    def test_fixed_command_roles(self):
        for command,role in [('rehearse','rehearsal'),('recover-rehearsal','rehearsal'),('promote','promote'),('recover','promote')]:
            self.assertEqual(t.select_profile(plan(),OP,command)[0],role)
    def test_clone_cannot_be_reused_as_live_profile(self):
        p=plan();p['profiles']['promote']['target']=p['profiles']['rehearsal']['target']
        with self.assertRaisesRegex(RuntimeError,'CANNOT_ADMIT_PROMOTION'):t.select_profile(p,OP,'promote')
    def test_test_environment_denied(self):
        p=plan();p['environment']='test'
        with self.assertRaisesRegex(RuntimeError,'OWN_VEREIN'):t.select_profile(p,OP,'rehearse')
    def test_operator_boolean_not_a_profile(self):
        p=plan();p['profiles']['promote']['ok']=True
        # Full host profile validation rejects extra metadata before measurements.
        p['ok']=True
        with self.assertRaisesRegex(RuntimeError,'EXACT_ROLE_SEPARATED'):t.select_profile(p,OP,'promote')
    def test_duplicate_json_fields_are_not_last_writer_wins(self):
        with self.assertRaisesRegex(RuntimeError,'DUPLICATE_JSON'):t.parse_json('{"role":"clone","role":"live"}')

class Files(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
        (self.root/'credentials.json').write_text('synthetic-secret')
        (self.root/'credentials.json').chmod(0o600)
    def tearDown(self):self.tmp.cleanup()
    def profile(self,rows):
        return {'schema':'bonni.verein-user-file-profile/v1','environment':'verein','operationId':OP,
                'sourceInventorySha256':t.digest(rows),'entries':[
                    {'path':r['path'],'classification':'data','targetPath':r['path'],'programPackage':None} for r in rows]}
    def test_whole_inventory_preserves_credential_metadata(self):
        before=t.file_inventory(self.root);p=self.profile(before)
        t.assert_preserved_user_files(p,before,t.file_inventory(self.root))
        (self.root/'credentials.json').chmod(0o644)
        with self.assertRaisesRegex(RuntimeError,'CREDENTIAL_METADATA_CHANGED'):
            t.assert_preserved_user_files(p,before,t.file_inventory(self.root))
    def test_every_entry_must_be_classified(self):
        rows=t.file_inventory(self.root);p=self.profile(rows);p['entries'].pop()
        with self.assertRaisesRegex(RuntimeError,'UNCLASSIFIED'):t.validate_file_profile(p,rows)
    def test_discard_is_not_a_supported_classification(self):
        rows=t.file_inventory(self.root);p=self.profile(rows);p['entries'][1]['classification']='discard'
        with self.assertRaisesRegex(RuntimeError,'NO_DISCARD'):t.validate_file_profile(p,rows)
    def test_license_cannot_be_replaced_as_program(self):
        (self.root/'extensions/licenses').mkdir(parents=True)
        (self.root/'extensions/licenses/license.json').write_text('synthetic-license')
        rows=t.file_inventory(self.root);p=self.profile(rows)
        entry=next(e for e in p['entries'] if e['path']=='extensions/licenses/license.json')
        entry.update(classification='program',programPackage='CORE')
        with self.assertRaisesRegex(RuntimeError,'LICENSES_ALWAYS'):t.validate_file_profile(p,rows)
    def test_external_hardlink_alias_rejected(self):
        with tempfile.TemporaryDirectory() as external:
            os.link(self.root/'credentials.json',Path(external)/'alias')
            with self.assertRaisesRegex(RuntimeError,'HARDLINK_OUTSIDE'):t.file_inventory(self.root)
    def test_link_does_not_read_external_secret(self):
        (self.root/'link').symlink_to('/etc/shadow')
        rows=t.file_inventory(self.root)
        self.assertEqual(next(r for r in rows if r['path']=='link')['kind'],'symlink')
        with self.assertRaisesRegex(RuntimeError,'SYMLINK_ESCAPES'):t.validate_file_profile(self.profile(rows),rows)

class Forest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
        self.bindings=[]
        for role in sorted(t.FOREST_ROOTS):
            path=self.root/role;path.mkdir();self.bindings.append({'role':role,'path':str(path)})
        (self.root/'storage/admin.json').write_text('synthetic-admin-config')
        (self.root/'licenses/existing.json').write_text('synthetic-existing-license')
        (self.root/'modules/app/stueberlapp').mkdir(parents=True)
        (self.root/'modules/app/stueberlapp/main.js').write_text('synthetic-old-program')
    def tearDown(self):self.tmp.cleanup()
    def profile(self,rows):
        entries=[]
        for row in rows:
            program=row['role']=='modules' and row['path'].startswith('app/stueberlapp')
            entries.append({'role':row['role'],'path':row['path'],'classification':'program' if program else 'data',
                            'targetPath':row['path'],'programPackage':'STUEBERLAPP' if program else None})
        return {'schema':'bonni.verein-user-file-profile/v2','environment':'verein','operationId':OP,
                'sourceInventorySha256':t.digest(rows),'roots':[{'role':k,'path':v} for k,v in sorted(t.FOREST_ROOTS.items())],
                'entries':entries}
    def test_exact_forest_preserves_original_data_but_allows_signed_program_replacement(self):
        before=t.capture_forest(self.bindings);profile=self.profile(before)
        t.validate_forest_profile(profile,before)
        (self.root/'modules/app/stueberlapp/main.js').write_text('synthetic-new-program')
        t.assert_preserved_forest(profile,before,t.capture_forest(self.bindings))
        (self.root/'storage/admin.json').write_text('changed-admin')
        with self.assertRaisesRegex(RuntimeError,'CREDENTIAL_METADATA_CHANGED'):
            t.assert_preserved_forest(profile,before,t.capture_forest(self.bindings))
    def test_every_directory_file_and_license_requires_a_classification(self):
        before=t.capture_forest(self.bindings);profile=self.profile(before);profile['entries'].pop()
        with self.assertRaisesRegex(RuntimeError,'UNCLASSIFIED_FOREST_ENTRY'):
            t.validate_forest_profile(profile,before)
    def test_source_data_cannot_be_relabelled_as_an_app_program(self):
        before=t.capture_forest(self.bindings);profile=self.profile(before)
        row=next(e for e in profile['entries'] if e['role']=='storage' and e['path']=='admin.json')
        row.update(classification='program',programPackage='STUEBERLAPP')
        with self.assertRaisesRegex(RuntimeError,'OUTSIDE_FIXED_PACKAGE_PATHS'):
            t.validate_forest_profile(profile,before)
    def test_test_or_host_root_cannot_be_selected_as_container_root(self):
        before=t.capture_forest(self.bindings);profile=self.profile(before);profile['roots'][0]['path']='/'
        with self.assertRaisesRegex(RuntimeError,'FIXED_CORE_CONTAINER_FOREST_ROOT'):
            t.validate_forest_profile(profile,before)
    def test_one_physical_root_cannot_claim_two_logical_roles(self):
        bindings=copy.deepcopy(self.bindings);bindings[1]['path']=bindings[0]['path']
        with self.assertRaisesRegex(RuntimeError,'FOREST_ROOT_ALIAS'):t.capture_forest(bindings)

class Journals(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name);self.root.chmod(0o700)
        # Disposable fixture ownership only. Production constant is always0;
        # no command line/environment mechanism can select a different owner.
        self.owner=patch.object(t,'ROOT_UID',os.geteuid());self.owner.start()
        self.j=t.Journal(self.root/'operation.jsonl',OP,H,'b'*64,'c'*64,'rehearsal')
    def tearDown(self):self.owner.stop();self.tmp.cleanup()
    def test_crash_requires_restore_not_replay(self):
        self.j.append('command-started','rehearse',H)
        with self.assertRaisesRegex(RuntimeError,'REQUIRES_ORIGINAL_RESTORE'):
            self.j.append('command-started','rehearse',H)
        self.j.append('command-started','recover-rehearsal',H)
        self.j.append('command-completed','recover-rehearsal',H)
        self.assertEqual(len(self.j.read()),3)
    def test_completion_cannot_be_fabricated_without_started_command(self):
        with self.assertRaisesRegex(RuntimeError,'NOT_STARTED_OR_ALREADY_COMPLETED'):
            self.j.append('command-completed','rehearse',H)
    def test_modified_previous_record_fails(self):
        self.j.append('command-started','rehearse',H)
        raw=self.j.path.read_text().replace('"phase":"command-started"','"phase":"command-completed"')
        self.j.path.write_text(raw)
        with self.assertRaisesRegex(RuntimeError,'JOURNAL_RECORD_CHANGED'):self.j.read()
    def test_cross_profile_resume_denied(self):
        self.j.append('command-started','rehearse',H)
        other=t.Journal(self.j.path,OP,H,'b'*64,'d'*64,'rehearsal')
        with self.assertRaisesRegex(RuntimeError,'CROSS_OPERATION_REPLAY'):other.read()
    def test_torn_write_is_not_a_completed_command(self):
        self.j.path.write_bytes(b'{"partial":')
        self.j.path.chmod(0o600)
        with self.assertRaisesRegex(RuntimeError,'TORN_JOURNAL'):self.j.read()
    def test_caller_ok_flag_does_not_become_a_restore_receipt(self):
        with self.assertRaisesRegex(RuntimeError,'EXACT_ORIGINAL_CORE_RESULT'):
            t.validate_core_result({'ok':True},'rehearse',OP,'rehearsal',H,'b'*64,'c'*64)
    def test_full_rehearsal_seal_binds_original_receipt_and_private_chain(self):
        keys=['originalRowsSha256','preservedOriginalRowsSha256','originalFilesSha256','preservedUserFilesSha256',
              'originalCredentialsSha256','restoredCredentialsSha256','sourceCatalogueSha256','restoredCatalogueSha256',
              'nativeRestoreReceiptSha256','oldRuntimeReceiptSha256','sourceAbsentTablesSha256','publicTablePassthroughSha256']
        result={'schema':'bonni.verein-supervised-command-result/v1','operationId':OP,'environment':'verein',
                'command':'seal','role':'rehearsal','intentSha256':H,'supervisorPlanSha256':'b'*64,
                'profileSha256':'c'*64,'coreIntegritySha256':'e'*64,'evidence':{key:'f'*64 for key in keys}}
        self.j.append('command-started','seal',H)
        self.j.append('command-completed','seal',t.digest(result))
        seal=t.completed_rehearsal_seal(self.j,result)
        self.assertEqual(seal['journalSequence'],2)
        result['evidence']['restoredCredentialsSha256']='a'*64
        with self.assertRaisesRegex(RuntimeError,'NOT_PRESERVED'):t.completed_rehearsal_seal(self.j,result)

if __name__=='__main__':unittest.main()
