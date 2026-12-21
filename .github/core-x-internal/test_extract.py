import hashlib
import json
import stat
import tempfile
import unittest
import zipfile
from pathlib import Path

from extract import extract


DEV = "0.1.22-x-DEV64"
STABLE = "0.1.23"


def sources(version=DEV):
    packages = {"": "@bonni/core-x", "apps/api/": "@bonni/core-api-x",
                "apps/backend/": "@bonni/core-backend-x", "apps/frontend/": "@bonni/core-frontend-x",
                "packages/http/": "@bonni/core-http", "packages/contracts/": "@bonni/core-contracts"}
    files = {f"{folder}package.json": json.dumps({"name": name, "version": version})
             for folder, name in packages.items()}
    files.update({"package-lock.json": "{}", "tsconfig.base.json": "{}", "tsconfig.tests.json": "{}",
                  "apps/APP-INSTALL-TRUST.json": "{}", "apps/backend/src/start.ts": "start()",
                  "apps/backend/dist/stale.js": "stale", "apps/backend/public/system/index.html": "old",
                  "apps/backend/bundled-modules/chat/frontend/dist/index.html": "keep",
                  "apps/backend/prisma/domains/assembled/foo.prisma": "old",
                  "apps/backend/scripts/deployment/core-x-container/entrypoint.mjs": "start()",
                  "CORE-INTEGRITY.pending.json": "stale", "docs/note.txt": "not runtime"})
    return files


def declarations():
    return {
        "app/test/module.manifest.json": json.dumps({"key": "app.test", "kind": "app", "version": "1.0.0",
                                                     "frontend": {"rpcContract": "contracts/frontend.json"},
                                                     "prisma": {"source": "prisma"}}),
        "app/test/contracts/frontend.json": json.dumps({"schemaVersion": "bonni.module-rpc/v1",
                                                       "moduleId": "app.test"}),
        "app/test/prisma/schema.prisma": "model Test { id Int @id }",
        "add-on/other/module.manifest.json": '{"key":"addon.other","kind":"addon","version":"1.0.0"}',
    }


def archive(file, data, prefix=""):
    with zipfile.ZipFile(file, "w", zipfile.ZIP_DEFLATED) as out:
        for name, value in data.items():
            out.writestr(prefix + name if isinstance(name, str) else name, value)
    return file


class ArchiveTest(unittest.TestCase):
    def setUp(self):
        area = tempfile.TemporaryDirectory()
        self.addCleanup(area.cleanup)
        self.path = Path(area.name)
        self.dest = self.path / "staging"
        self.src = self.path / "source.zip"
        self.modules = self.path / "modules.zip"

    def test_internal_zip_rebuilds_only_generated_outputs(self):
        files = sources()
        files["SHA256SUMS"] = "".join(hashlib.sha256(v.encode()).hexdigest() + "  " + p + "\n"
                                      for p, v in files.items())
        archive(self.src, files, "Bonni-Core-" + DEV + "/")
        archive(self.modules, declarations(), "modules/")
        extract(self.src, DEV, self.dest, self.modules)
        self.assertEqual((self.dest / "apps/backend/bundled-modules/chat/frontend/dist/index.html").read_text(),
                         "keep")
        self.assertTrue((self.dest / "modules/app/test/prisma/schema.prisma").is_file())
        for name in ("apps/backend/public/system", "apps/backend/dist", "apps/backend/prisma/domains/assembled",
                     "CORE-INTEGRITY.pending.json", "docs"):
            self.assertFalse((self.dest / name).exists())
        files["docs/note.txt"] = "post-build change"
        archive(self.src, files)
        with self.assertRaisesRegex(ValueError, "checksum mismatch"):
            extract(self.src, DEV, self.path / "bad")

    def test_flat_stable_source(self):
        archive(self.src, sources(STABLE))
        extract(self.src, STABLE, self.dest)
        self.assertTrue((self.dest / "apps/backend/scripts/deployment/core-x-container/entrypoint.mjs").is_file())
        with self.assertRaises(ValueError):
            extract(self.src, STABLE, self.dest)

    def test_reject_ambiguous_or_dangerous_input(self):
        link = zipfile.ZipInfo("apps/backend/src/link")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for name in ("../../elsewhere", "/absolute", "C:\\elsewhere", "apps/.env.local", "profiles/a.bonni",
                     "private/key.json", "app/test/module.manifest.json", "modules/x", "PACKAGE.JSON", link):
            with self.subTest(path=name):
                archive(self.src, {**sources(), name: "test"})
                with self.assertRaises(ValueError):
                    extract(self.src, DEV, self.dest)
                self.assertFalse(self.dest.exists())

    def test_version_identity_and_limits(self):
        for change in ({"package.json": '{"name":"@bonni/core-x","version":"0.1.23"}'},
                       {"apps/api/package.json": '{"name":"another","version":"' + DEV + '"}'},
                       {"SHA256SUMS": "0" * 64 + "  not-present.txt\n"},
                       {"unused/file": b"x" * (32 * 1024 * 1024 + 1)}):
            archive(self.src, {**sources(), **change})
            with self.assertRaises(ValueError):
                extract(self.src, DEV, self.dest)
            self.assertFalse(self.dest.exists())

    def test_reject_site_code_secrets_and_incomplete_contracts(self):
        archive(self.src, sources())
        for change in ({"app/test/backend.js": "hello()"}, {"app/test/extra.json": "{}"},
                       {"app/test/contracts/frontend.json": "{}"},
                       {"app/test/module.manifest.json": '{"key":"app.test","client_secret":"synthetic"}'},
                       {"app/test/prisma/schema.prisma": 'generator exec { provider = "custom" }'},
                       {"app/test/prisma/schema.prisma": None}, {"app/test/contracts/frontend.json": None}):
            merged = {**declarations(), **change}
            archive(self.modules, {path: data for path, data in merged.items() if data is not None})
            with self.assertRaises(ValueError):
                extract(self.src, DEV, self.dest, self.modules)
            self.assertFalse(self.dest.exists())


if __name__ == "__main__":
    unittest.main()
