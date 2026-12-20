# Core48 SMB browser check

This review bundles the actual Core48 provider chooser, SMB form, API helper and CSS and runs them in Chromium 158. All API replies are local synthetic fixtures. Unapproved fetches fail before transport, and browser network interception permits only the local static fixture files. No NAS, BoCo, production session or external service is contacted.

The five passing workflow groups cover automatic failure, preserved inputs, manual settings, automatic retry with retained port/SMB3/encryption constraints, explicit Test then Save, password clearing, and one public callback. The simulated Save response represents a backend check; this browser review does not itself verify a live SMB server or the backend transport.

- Evidence: `browser-review-results.json`
- Script: `browser-review.mjs`
- Screenshot: `../smb-manual-ui-preview.png`

The screenshot contains only a fake username and a masked fake password, and is visibly marked as a local test preview. No feature source was changed for this check.
