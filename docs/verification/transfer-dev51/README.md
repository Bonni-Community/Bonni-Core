# Core51 transfer form verification

The new transfer API helper and actual rendered form are covered by `apps/frontend/tests/transfer-connections.test.mjs`: 16 passing tests. The existing SMB and Nextcloud form suites remain green alongside it (47 focused tests in total).

`browser-check.mjs` bundles the actual chooser, transfer form, API helper and CSS and runs them in Chromium 158. All HTTP replies and saved connection entries are local synthetic fixture data. Static files are served only from localhost; unapproved network requests are blocked. Its temporary bundle lives in the operating system temporary directory and is removed after the run. No screenshots are captured or included.

The seven browser groups verify the existing 12-card chooser and tabs, derived/default and explicit ports, retained common inputs, SFTP comparison and explicit host-key confirmation followed by retest, trust reset on changed targets, mismatch rejection without replacement acceptance, one public Save callback with password clearing, explicit plaintext FTP consent, no automatic FTPS-to-FTP fallback, and iPad/narrow layout reachability.

This browser fixture verifies frontend behavior. It does not prove a live FTP/FTPS/SFTP handshake or remote authentication. Those transport and server-side checks are covered separately by backend tests. No real file server, NAS, Nextcloud, BoCo or production session is contacted.

Run from the Core root:

```sh
node --test apps/frontend/tests/transfer-connections.test.mjs apps/frontend/tests/smb-connections.test.mjs apps/frontend/tests/nextcloud-connections.test.mjs
node docs/verification/transfer-dev51/browser-check.mjs
```
