# Core49 Nextcloud dialog verification

The new form and API helper are covered by `apps/frontend/tests/nextcloud-connections.test.mjs`. The unchanged SMB workflow is checked alongside its deliberately updated chooser entry test. Together these focused suites pass 31 tests.

`browser-check.mjs` bundles the actual Core49 dialog, forms, API helper and CSS and exercises them in Chromium 158. All API replies, saved connections and Bonni shares are local synthetic fixture data. The browser allows only its local static files; the fixture rejects every unapproved API origin/path before transport. No Nextcloud server, NAS, BoCo, production token or external service is contacted.

The seven browser groups verify the tab order and default, actual saved-list/share callbacks, Mobilgeräte naming, top X and Escape without a lower close button, automatic failure and manual autofill, retained explicit DAV/folder/read-only settings, explicit Test then Save, password clearing, one public Nextcloud callback, and iPad portrait/narrow layouts without horizontal overflow.

`browser-results.json` is the latest machine-readable result. The browser screenshots were used only for internal inspection and are omitted from this package. The screenshot names in the result identify those internal captures; rerunning the script can reproduce them. They are not evidence of a live Nextcloud connection. The Save response in the fixture represents a backend recheck; real transport/server behavior is covered separately by backend tests.

Run the focused checks from the Core root:

```sh
node --test apps/frontend/tests/nextcloud-connections.test.mjs apps/frontend/tests/smb-connections.test.mjs
node docs/verification/nextcloud-dev49/browser-check.mjs
```
