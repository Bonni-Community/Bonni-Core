# Core52 WebDAV form verification

The new WebDAV helper and rendered form are covered by `apps/frontend/tests/webdav-connections.test.mjs`: 17 passing tests. The existing SMB, Nextcloud and transfer form suites remain green alongside it (64 focused tests in total).

Automatic setup uses the exact supplied HTTPS collection URL. It never adds a provider-specific or username path. The optional manual override stays on the same origin; clearing it uses the supplied collection again. Entered endpoints, relative folders and read-only settings survive mode changes. Successful tests are invalidated by edits, and Save is a separate checked API call.

`browser-check.mjs` bundles the actual chooser, WebDAV form, API helper and CSS and runs them in Chromium 158. All HTTP replies, saved connections and shared folders are local synthetic fixture data. Static files are served only from localhost, unapproved network requests are blocked, and the temporary bundle is created under the operating system temporary directory and removed after the run. No screenshots are captured or included.

The eight browser groups cover the approved tabs and controls, saved-list/share callbacks, automatic failure and manual prefill, blank override fallback to the exact collection, retained explicit endpoints and settings, explicit Test then Save with one public callback and password clearing, iPad/narrow layouts, and top X/Escape closing. The browser does not prove a live remote handshake or authentication. Those server/transport checks are covered separately by backend tests. No real WebDAV server, NAS, Nextcloud, FTP server, BoCo or production session is contacted.

Run from the Core root:

```sh
node --test apps/frontend/tests/webdav-connections.test.mjs apps/frontend/tests/nextcloud-connections.test.mjs apps/frontend/tests/smb-connections.test.mjs apps/frontend/tests/transfer-connections.test.mjs
node docs/verification/webdav-dev52/browser-check.mjs
```
