# Central desktop document integration

## Implemented

The central Core frontend uses `dashboardDocumentsApi.js` to consume existing authenticated application APIs. No new document database, personnel application, backend permission bypass or simulated submission is introduced.

- Kontor capability and own processing states: `GET /api/apps/kontorapp/me/expense-submissions`.
- Original file: the existing Core archive download route, which rechecks the current reader's archive permissions.
- Kontor handoff: `POST /api/apps/kontorapp/me/receipts`, then `POST /api/apps/kontorapp/me/expense-submissions` with recipient `CLUB` or `STUEBERL`.
- Correction after an interrupted handoff uses the existing own-receipt `PATCH` endpoint and its expected revision.
- Retry retains only account/Core-scoped receipt IDs and opaque metadata hashes in session storage. Original bytes, receipt text and credentials are not persisted by this adapter. Confirmed expense rows are read again from Kontor, including its current processing status.
- Where Kontor is absent or does not provide the Stüberl route, the existing independent Stüberl receipt route is available only after Core's actual registry confirms installation and the native member analysis confirms the current account, linked member and enabled member portal. The existing original archive file ID is submitted directly, without copying its content to a separate store.
- Native Stüberl `FinanceReceipt` has no processing-status field or own receipt-list route. The adapter confirms only the actual persisted receipt (`Beleg bei Stüberl gespeichert`), sets no invented review state and exposes `processingStatusAvailable: false`.
- Requests use the active Core endpoint only, `no-store` and sensitive request diagnostics. Adapter disposal and caller cancellation prevent later mutations and stale result delivery after account changes.

## Existing personnel document boundary

Core44 provisions an owner-specific archive `DOCUMENTS` root. Its read-only permissions are existing Core permissions. There is no source binding that automatically copies or projects personnel `PeopleDocument` rows into that archive root.

Audited current sources: Core44, Kontor132 and RessortApp DEV4. Kontor's `members/{memberId}/documents` routes are staff/protected-data routes, with the established private-access challenge. RessortApp DEV4 provides personal absence/leave data but no employee self-document or Personalakte API. These staff routes are not reused as an ordinary employee self-service route. The desktop can show documents actually returned by the existing authorized owner archive; it must not claim those automatically include all personnel records.

## Verification

`node --test verification/dev45/document-integrations.test.mjs`: 9 passed, 0 failed.

The tests execute the actual adapter with synthetic transport responses matching the audited existing API contracts. They cover validation, both expense recipients, interrupted handoff and original reuse, corrections, account/Core isolation, denied source access, lifetime cancellation, native Stüberl independence, installation checks and mismatched account rejection. This is a local adapter verification; no production document or live account was accessed and no current production integration is claimed.
