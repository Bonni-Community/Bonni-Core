# Core53 cloud, server USB and device browser verification

All checks in this directory use local synthetic data. They do not connect to a real cloud account, NAS, USB volume, Apple account, BoCo, or user files.

The shared browser now dispatches saved cloud, server USB and device folders to their actual adapters. Existing SMB, Nextcloud, FTP/FTPS/SFTP and WebDAV dispatch is retained. The API fixtures reject unapproved requests, and browser traffic is allowlisted to the temporary localhost fixture only.

## Device behavior and limits

- An OS folder is selected directly from a user click through `showDirectoryPicker` when supported. A selected iCloud folder must already be synchronized on that device. Bonni does not ask for Apple credentials or claim to implement an iCloud cloud API.
- When the picker is unavailable, the iCloud form offers the existing authorized Bonni upload flow. It does not create a connected drive. A native device bridge or a browser with the required directory capability is needed for live access in that case.
- App Folder also supports a real OPFS directory, explicitly named **App-Ordner in diesem Browser**. It lives in this browser profile, rather than an OS or iCloud folder. Its directory namespace is derived from the verified Bonni owner scope; different accounts do not share the same app directory through Bonni.
- Device handles remain in memory for the active owner and session. Logout, session revocation and account/session changes clear references and invalidate pending operations. Handles and permissions are not serialized into origin-wide IndexedDB or sent to Bonni. Browser/OS permission grants themselves remain subject to browser settings.
- OPFS files can remain in the browser profile after logout and can be reopened by that Bonni account in a later session; clearing browser site data removes them. Bonni does not claim that OPFS is encrypted or protected against someone controlling that browser profile.
- Files are limited to 25 MiB. Upload, folder creation and nonrecursive deletion use actual file-system handles where supported. Rename is disabled because this adapter does not assume portable native rename support. Writes check for an existing target and are serialized per connection, but the browser API provides no atomic exclusive-create guarantee against changes by another OS application.
- Server USB is a separate Core API. Its frontend uses only an approved opaque volume ID and relative paths; no host mount path is accepted from a device picker. Server permissions and mounted-volume checks remain authoritative.

## Evidence

`node docs/verification/cloud-dev53/device/browser-check.mjs` bundles the actual local form, shared browser and CSS into an isolated localhost fixture. The real Chromium run uses ephemeral OPFS test files plus synthetic native picker handles and records its result in `browser-results.json`.

The focused frontend regression command is:

```sh
node --test apps/frontend/tests/smb-browser.test.mjs apps/frontend/tests/nextcloud-browser.test.mjs apps/frontend/tests/transfer-browser.test.mjs apps/frontend/tests/webdav-browser.test.mjs apps/frontend/tests/explorer-preferences.test.mjs apps/frontend/tests/program-sessions-host.test.mjs apps/frontend/tests/local-folder.test.mjs apps/frontend/tests/cloud-browser.test.mjs apps/frontend/tests/usb-browser.test.mjs
```

Cloud files retain opaque provider IDs in transport paths, distinct from new-name segments. Duplicate Google Drive names stay separate. Breadcrumbs use the returned friendly trail, and unsupported entries cannot be opened or mutated. Cloud folder deletion and cross-provider copy/cut remain unavailable in this stage. No production provider interoperability claim follows from these local fixtures.
