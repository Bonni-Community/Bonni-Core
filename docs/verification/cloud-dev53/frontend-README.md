# Core DEV53 connection form verification

The actual Core connection chooser, Cloud configuration/OAuth forms, server USB form, API helpers and styles were exercised locally. The provider replies, app registration, grants, callbacks and USB publication are synthetic test fixtures. No production service, provider account, NAS, BoCo server or physical USB device was contacted.

- `apps/frontend/tests/cloud-connections.test.mjs`: 19 tests. Fixed sensitive API routes, authorization URL/provider/state validation, actual-client secret redaction, admin setup/CAS/read-only configuration, popup ownership, cancellation/account isolation, BroadcastChannel fallback, no OAuth response-state persistence, and chooser routing.
- `apps/frontend/tests/usb-connections.test.mjs`: 8 tests. Published volume IDs only, no server paths, honest unconfigured/unavailable states, read-only constraints, separate Test/Save, no false success, cancellation and owner isolation.
- `frontend-focused-tests.log`: 91 passing connection regressions across Cloud, USB, SMB, Nextcloud, FTP/SFTP and WebDAV; zero failures/skips.
- `frontend-types.log`: frontend TypeScript check passed.
- `browser-check.mjs` / `browser-results.json`: 10 passing Chromium workflow checks, including all four Cloud gates, administrator setup, strict popup callback checks, a native same-origin BroadcastChannel, USB Test/Save and portrait/narrow layouts. The popup navigation itself is a synthetic transport so no external URL is opened. Remote or unapproved browser requests are aborted. No screenshots were produced.

The shared Core client still records endpoint health in `runtimeEndpoint`. For sensitive requests it no longer derives that record from response bodies, preventing OAuth grant state from being persisted as runtime metadata. The tests verify that codes, grant state, app secrets and member bearer tokens do not enter browser storage.

Cloud provider app credentials and publicly configured callback URLs are still required for a real connection. A real device/browser compatibility test and a real published server USB test remain deployment checks; passing fixtures do not establish live connectivity.
