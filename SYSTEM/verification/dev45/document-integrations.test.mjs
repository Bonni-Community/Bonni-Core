import assert from "node:assert/strict";
import test from "node:test";
import {
  createDashboardDocumentIntegration,
  dashboardReceiptMetadata,
} from "../../apps/frontend/src/system/api/dashboardDocumentsApi.js";

const archiveFile = { id: "source-a", originalName: "Einkauf.pdf", displayName: "Einkauf", sizeBytes: 27 };
const form = { issuer: "Testgeschäft", receiptDate: "2026-12-18", amount: "12,34", receiptNo: "B-12", note: "Material für den Vereinsabend" };
const blob = new Blob(["%PDF-1.4 synthetic receipt"], { type: "application/pdf" });
const storage = () => {
  const rows = new Map();
  return { getItem: key => rows.get(key) ?? null, setItem: (key, value) => rows.set(key, value), rows };
};

function backend(overrides = {}) {
  const state = { submissions: [], receipts: [], calls: [], failSubmission: false, ...overrides };
  const request = async (path, options = {}) => {
    state.calls.push({ path, ...options });
    assert.equal(options.allowFailover, false, "Private receipt operations stay on the active Core");
    assert.equal(options.sensitive, true, "Private metadata is excluded from request diagnostics");
    assert.equal(options.cache, "no-store");
    options.signal?.throwIfAborted();
    const method = options.method || "GET";
    if (path === "/api/apps/kontorapp/me/expense-submissions" && method === "GET") {
      return { submissions: state.submissions, next: null, canSubmit: true, stueberlAvailable: true };
    }
    if (path === "/api/system/explorer/workspace/files/source-a/download") {
      if (state.denyOriginal) throw Object.assign(new Error("Original gesperrt"), { status: 403 });
      return blob;
    }
    if (path === "/api/apps/kontorapp/me/receipts" && method === "POST") {
      const receipt = { id: `receipt-${state.receipts.length + 1}`, revision: 1, ...options.body };
      state.receipts.push(receipt);
      return { ok: true, receipt };
    }
    if (path.startsWith("/api/apps/kontorapp/me/receipts/") && method === "PATCH") {
      const id = decodeURIComponent(path.split("/").at(-1));
      const receipt = state.receipts.find(row => row.id === id);
      assert.equal(options.body.revision, receipt.revision);
      Object.assign(receipt, options.body, { revision: receipt.revision + 1 });
      return { ok: true, receipt };
    }
    if (path === "/api/apps/kontorapp/me/expense-submissions" && method === "POST") {
      if (state.failSubmission) { state.failSubmission = false; throw Object.assign(new Error("Kontor vorübergehend nicht erreichbar"), { status: 503 }); }
      const submission = { id: "submission-1", sourceReceiptId: options.body.receiptId, recipient: options.body.recipient,
        status: "SUBMITTED", revision: 1, history: [{ status: "SUBMITTED", at: "2026-12-18T19:00:00Z" }] };
      state.submissions.push(submission);
      return { ok: true, submission };
    }
    throw new Error(`Unexpected contract route: ${method} ${path}`);
  };
  return { state, request };
}

test("receipt fields follow existing Kontor metadata boundaries", () => {
  const parsed = dashboardReceiptMetadata(form);
  assert.equal(parsed.amount, "12.34");
  assert.equal(parsed.reason, form.note);
  assert.equal(parsed.category, "OTHER");
  for (const receiptDate of ["2026-02-29", "2026-04-31", "2026-13-01", "2026-12-00", ""]) {
    assert.throws(() => dashboardReceiptMetadata({ ...form, receiptDate }), { code: "DASHBOARD_RECEIPT_DATE_INVALID" });
  }
  for (const amount of ["0", "-1", "12.345", "1.000,00", "NaN", "10000000"]) {
    assert.throws(() => dashboardReceiptMetadata({ ...form, amount }), { code: "DASHBOARD_RECEIPT_AMOUNT_INVALID" });
  }
  assert.throws(() => dashboardReceiptMetadata({ ...form, note: "" }), /Verwendungszweck/);
  assert.throws(() => dashboardReceiptMetadata({ ...form, receiptNo: "x".repeat(81) }), { code: "DASHBOARD_RECEIPT_NUMBER_INVALID" });
});

test("both destinations are capabilities of the existing real expense workflow", async () => {
  const { request } = backend();
  const service = createDashboardDocumentIntegration({ token: "actor-a", ownerKey: "core-a:actor-a", request, storage: null });
  const targets = await service.loadTargets();
  assert.deepEqual(targets.targets.map(({ id, available }) => [id, available]), [["stueberl", true], ["kontor", true]]);
  service.dispose();
});

test("a failed submit reuses the saved personal receipt across recreation and returns live state on retry", async () => {
  const store = storage();
  const { request, state } = backend({ failSubmission: true });
  let service = createDashboardDocumentIntegration({ token: "actor-a", ownerKey: "core-a:actor-a", request, storage: store });
  await assert.rejects(service.submitDocument(archiveFile, "kontor", form), { status: 503 });
  assert.equal(state.receipts.length, 1, "The original has genuinely been stored once");
  assert.equal(state.submissions.length, 0, "A failure must not create a cosmetic submitted state");
  const saved = [...store.rows.values()].join("");
  for (const confidential of [form.issuer, form.note, "Einkauf.pdf", "JVBERi", "actor-a"]) assert.equal(saved.includes(confidential), false);
  service.dispose();
  service = createDashboardDocumentIntegration({ token: "actor-a-new-session", ownerKey: "core-a:actor-a", request, storage: store });
  const result = await service.submitDocument(archiveFile, "kontor", form);
  assert.equal(result.status, "SUBMITTED");
  assert.equal(result.statusLabel, "Eingereicht");
  assert.equal(state.receipts.length, 1, "Retry does not create another original");
  assert.equal(state.calls.filter(call => call.path.includes("/files/source-a/download")).length, 1);
  state.submissions[0].status = "REVIEW";
  const current = await service.submitDocument(archiveFile, "kontor", form);
  assert.equal(current.status, "REVIEW", "An existing submission is read back from the server");
  const states = await service.loadSubmissionStates();
  assert.equal(states.statesByFileId[archiveFile.id].statusLabel, "In Bearbeitung");
  await assert.rejects(service.submitDocument(archiveFile, "stueberl", form), { code: "DASHBOARD_SUBMISSION_RECIPIENT_CONFLICT" });
  assert.equal(state.submissions.length, 1);
  service.dispose();
});

test("receipt metadata can be corrected after a failed submit without copying the original again", async () => {
  const { request, state } = backend({ failSubmission: true });
  const service = createDashboardDocumentIntegration({ token: "actor-a", ownerKey: "core-a:actor-a", request, storage: null });
  await assert.rejects(service.submitDocument(archiveFile, "stueberl", form), { status: 503 });
  const result = await service.submitDocument(archiveFile, "stueberl", { ...form, amount: "18,00" });
  assert.equal(result.submission.recipient, "STUEBERL");
  assert.equal(state.receipts.length, 1);
  assert.equal(state.receipts[0].amount, "18.00");
  assert.equal(state.calls.filter(call => call.method === "PATCH").length, 1);
  service.dispose();
});

test("receipt references are isolated between different accounts and Core instances", async () => {
  const store = storage();
  for (const ownerKey of ["core-a:actor-a", "core-a:actor-b", "core-b:actor-a"]) {
    const { request, state } = backend();
    const service = createDashboardDocumentIntegration({ token: ownerKey, ownerKey, request, storage: store });
    await service.submitDocument(archiveFile, "kontor", form);
    assert.equal(state.receipts.length, 1, "No other user's reference can skip this user's receipt creation");
    service.dispose();
  }
  assert.equal(store.rows.size, 3);
});

test("denied original access cannot submit or leave a fake status", async () => {
  const { request, state } = backend({ denyOriginal: true });
  const service = createDashboardDocumentIntegration({ token: "actor-a", ownerKey: "core-a:actor-a", request, storage: null });
  await assert.rejects(service.submitDocument(archiveFile, "kontor", form), { status: 403 });
  assert.equal(state.receipts.length, 0);
  assert.equal(state.submissions.length, 0);
  service.dispose();
});

test("unavailable capabilities disable destinations and cancellation stops later mutations", async () => {
  const denied = createDashboardDocumentIntegration({ token: "actor-a", ownerKey: "core-a:actor-a", storage: null,
    request: async () => { throw Object.assign(new Error("Nicht freigegeben"), { status: 403 }); } });
  assert.equal((await denied.loadTargets()).targets.every(target => target.available === false), true);
  denied.dispose();
  let called = 0;
  let service;
  const request = async () => {
    called++;
    service.dispose();
    return { submissions: [], next: null, canSubmit: true, stueberlAvailable: true };
  };
  service = createDashboardDocumentIntegration({ token: "actor-a", ownerKey: "core-a:actor-a", storage: null, request });
  await assert.rejects(service.submitDocument(archiveFile, "kontor", form), { name: "AbortError" });
  assert.equal(called, 1, "No original read or mutation follows an owner/lifetime change");
});

test("Stüberl remains independently usable through its real authorized receipt endpoint", async () => {
  const calls = [];
  const request = async (path, options = {}) => {
    calls.push({ path, ...options });
    if (path === "/api/apps/kontorapp/me/expense-submissions") throw Object.assign(new Error("Kontor fehlt"), { status: 404 });
    if (path.endsWith("/member/analysis")) return { dock: "member", phase: "analysis",
      data: { core: { member: { id: "member-a" }, configuredModules: { memberPortal: true } }, user: { accountId: "actor-a" } } };
    if (path.endsWith("/member/receipts") && options.method === "POST") {
      assert.equal(options.body.fileId, archiveFile.id);
      assert.equal(options.body.amountCents, 1234);
      assert.equal("file" in options.body, false, "Native Stüberl reuses the actual archive file ID");
      return { ok: true, receipt: { id: "native-receipt-a", fileId: archiveFile.id, createdByAccountId: "actor-a", createdAt: "2026-12-18T19:00:00Z" } };
    }
    throw new Error(`Unexpected ${path}`);
  };
  const service = createDashboardDocumentIntegration({ token: "actor-a", accountId: "actor-a", ownerKey: "core-a:actor-a", stueberlInstalled: true, request, storage: null });
  const targets = await service.loadTargets();
  assert.equal(targets.targets.find(target => target.id === "stueberl").available, true);
  assert.equal(targets.targets.find(target => target.id === "kontor").available, false);
  const result = await service.submitDocument(archiveFile, "stueberl", form);
  assert.equal(result.receipt.id, "native-receipt-a");
  assert.equal(result.status, null, "FinanceReceipt has no invented review state");
  assert.equal(result.processingStatusAvailable, false);
  assert.equal(calls.some(call => call.path.includes("/workspace/files/")), false, "No duplicate original is copied for native Stüberl");
  service.dispose();
});

test("a shortcut alone or a mismatched native member account cannot enable Stüberl submission", async () => {
  for (const [installed, returnedAccount] of [[false, "actor-a"], [true, "another-account"]]) {
    const calls = [];
    const request = async (path, options = {}) => {
      calls.push({ path, ...options });
      if (path.includes("kontorapp")) throw Object.assign(new Error("Kontor fehlt"), { status: 404 });
      if (path.endsWith("/analysis")) return { dock: "member", phase: "analysis",
        data: { core: { member: { id: "member-a" }, configuredModules: { memberPortal: true } }, user: { accountId: returnedAccount } } };
      throw new Error("An unauthorized native mutation was attempted");
    };
    const service = createDashboardDocumentIntegration({ token: "actor-a", accountId: "actor-a", ownerKey: "core-a:actor-a", stueberlInstalled: installed, request, storage: null });
    assert.equal((await service.loadTargets()).targets.every(target => target.available === false), true);
    await assert.rejects(service.submitDocument(archiveFile, "stueberl", form));
    assert.equal(calls.some(call => call.method === "POST"), false);
    service.dispose();
  }
});
