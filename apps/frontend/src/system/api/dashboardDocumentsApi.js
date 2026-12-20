import { apiRequest } from "./apiClient.js";

const KONTOR_BASE = "/api/apps/kontorapp/me";
const ARCHIVE_BASE = "/api/system/explorer/workspace";
const STUEBERL_MEMBER = "/api/apps/stueberlapp/application-docks/member";
const MAX_RECEIPT_BYTES = 8 * 1024 * 1024;
const LINK_PREFIX = "bonni.desktop.receipt-links.v1:";
const MAX_LINKS = 256;
const RECEIPT_EXTENSIONS = /\.(pdf|jpe?g|png|webp)$/iu;

export const DASHBOARD_SUBMISSION_STATUS = Object.freeze({
  SUBMITTED: "Eingereicht",
  REVIEW: "In Bearbeitung",
  QUESTION: "Rückfrage offen",
  ANSWERED: "Rückfrage beantwortet",
  APPROVED: "Freigegeben",
  PAID: "Ausgezahlt",
  PAYOUT_REVIEW: "Auszahlung prüfen",
});

function failure(code, message, status = 400) {
  return Object.assign(new Error(message), { code, status });
}

function text(value, maximum, label) {
  const result = String(value ?? "").trim();
  if (!result || result.length > maximum) {
    throw failure("DASHBOARD_RECEIPT_METADATA_INVALID", `${label} muss ausgefüllt sein und darf höchstens ${maximum} Zeichen enthalten.`);
  }
  return result;
}

export function dashboardReceiptMetadata(value = {}) {
  const vendor = text(value.issuer ?? value.vendor, 120, "Firma oder Geschäft");
  const receiptDate = String(value.receiptDate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(receiptDate)
    || !Number.isFinite(Date.parse(`${receiptDate}T00:00:00Z`))
    || new Date(`${receiptDate}T00:00:00Z`).toISOString().slice(0, 10) !== receiptDate) {
    throw failure("DASHBOARD_RECEIPT_DATE_INVALID", "Bitte ein gültiges Belegdatum angeben.");
  }
  const amount = String(value.amount ?? "").trim().replace(",", ".");
  if (!/^(\d{1,7})(?:\.(\d{1,2}))?$/u.test(amount) || Number(amount) <= 0) {
    throw failure("DASHBOARD_RECEIPT_AMOUNT_INVALID", "Bitte einen Belegbetrag über 0 € mit höchstens zwei Nachkommastellen angeben.");
  }
  const reason = text(value.reason ?? value.note, 220, "Anlass / Verwendungszweck");
  const receiptNumber = String(value.receiptNo ?? value.receiptNumber ?? "").trim();
  if (receiptNumber.length > 80) {
    throw failure("DASHBOARD_RECEIPT_NUMBER_INVALID", "Die Bon- oder Rechnungsnummer darf höchstens 80 Zeichen enthalten.");
  }
  return { vendor, receiptDate, amount, reimbursed: "0", category: "OTHER", receiptNumber, reason };
}

function receiptName(file) {
  const name = String(file?.originalName || file?.downloadName || file?.displayName || file?.name || "")
    .replace(/[\u0000-\u001f\u007f/\\]/gu, "_").trim();
  if (!name || name.length > 200 || !RECEIPT_EXTENSIONS.test(name)) {
    throw failure("DASHBOARD_RECEIPT_FILE_TYPE_INVALID", "Für eine Auslage wird eine PDF-, JPG-, PNG- oder WebP-Datei benötigt.", 415);
  }
  return name;
}

async function base64(blob, signal) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return btoa(binary);
}

async function metadataStamp(metadata) {
  // Only an opaque comparison hash is retained, never receipt metadata or bytes.
  if (!globalThis.crypto?.subtle) return null;
  const { reason, ...receipt } = metadata;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(receipt)));
  return [...new Uint8Array(hash)].map(value => value.toString(16).padStart(2, "0")).join("");
}

function receiptLink(value) {
  return value && typeof value === "object" && typeof value.fileId === "string" && value.fileId
    && typeof value.requestKey === "string" && value.requestKey
    && (value.receiptId === undefined || typeof value.receiptId === "string")
    && (value.revision === undefined || Number.isSafeInteger(value.revision) && value.revision >= 1)
    && (value.stamp === null || typeof value.stamp === "string")
    ? { fileId: value.fileId, requestKey: value.requestKey, receiptId: value.receiptId,
      revision: value.revision, stamp: value.stamp } : null;
}

function readLinks(storage, key) {
  if (!storage || !key) return [];
  try {
    const saved = JSON.parse(storage.getItem(key) || "[]");
    return Array.isArray(saved) ? saved.slice(-MAX_LINKS).map(receiptLink).filter(Boolean) : [];
  } catch { return []; }
}

function storageOrNull() {
  try { return globalThis.sessionStorage || null; } catch { return null; }
}

function requestKey() {
  return `desktop-receipt-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
}

function statusResult(submission, target) {
  if (!submission?.id || !submission.status || !Object.hasOwn(DASHBOARD_SUBMISSION_STATUS, submission.status)) {
    throw failure("DASHBOARD_SUBMISSION_RESPONSE_INVALID", "Die Buchhaltung hat keinen prüfbaren Einreichungsstand geliefert.", 502);
  }
  return { target, submission, status: submission.status, statusLabel: DASHBOARD_SUBMISSION_STATUS[submission.status] };
}

/**
 * Central Core adapter for the existing Kontor receipt/expense workflows.
 * Reference links retain only IDs and hashes. All document bytes and authority
 * remain in the existing authenticated archive and Kontor services.
 */
export function createDashboardDocumentIntegration({ token, ownerKey, accountId = "", stueberlInstalled = false, request = apiRequest, storage = storageOrNull() } = {}) {
  const lifetime = new AbortController();
  const secureRequest = (path, options) => request(path, { ...options, allowFailover: false, sensitive: true, cache: "no-store" });
  const storageKey = ownerKey ? LINK_PREFIX + encodeURIComponent(String(ownerKey)) : null;
  const links = new Map(readLinks(storage, storageKey).map(link => [link.fileId, link]));
  const pending = new Set();

  function remember(link) {
    links.delete(link.fileId);
    links.set(link.fileId, link);
    while (links.size > MAX_LINKS) links.delete(links.keys().next().value);
    if (!storage || !storageKey) return;
    try { storage.setItem(storageKey, JSON.stringify([...links.values()])); } catch { /* Session-only fallback. */ }
  }

  async function run(signal, action) {
    if (!token || !ownerKey) throw failure("DASHBOARD_DOCUMENT_IDENTITY_REQUIRED", "Für die Einreichung ist eine persönliche Anmeldung erforderlich.", 401);
    const sources = [lifetime.signal, ...(signal ? [signal] : [])];
    const fallback = new AbortController();
    const abort = () => fallback.abort();
    const useNative = typeof AbortSignal.any === "function";
    if (!useNative) sources.forEach(source => source.addEventListener("abort", abort, { once: true }));
    const combined = useNative ? AbortSignal.any(sources) : fallback.signal;
    const check = () => { lifetime.signal.throwIfAborted(); signal?.throwIfAborted(); combined.throwIfAborted(); };
    try {
      check();
      const result = await action(combined, check);
      check();
      return result;
    } finally {
      if (!useNative) sources.forEach(source => source.removeEventListener("abort", abort));
    }
  }

  async function listPage(signal, after = "") {
    const result = await secureRequest(`${KONTOR_BASE}/expense-submissions${after ? `?after=${encodeURIComponent(after)}` : ""}`, { token, signal });
    if (!result || result.ok === false || !Array.isArray(result.submissions) || typeof result.canSubmit !== "boolean") {
      throw failure("DASHBOARD_SUBMISSIONS_RESPONSE_INVALID", "Die Buchhaltung hat keine gültige Einreichungsübersicht geliefert.", 502);
    }
    return result;
  }

  async function nativeStueberlAccess(signal, check) {
    // Installation is supplied by Core's registry; a shortcut or guessed role
    // must never turn on an application capability by itself.
    if (stueberlInstalled !== true || !accountId) return null;
    try {
      const result = await secureRequest(`${STUEBERL_MEMBER}/analysis`, { token, signal });
      check();
      if (result?.ok === false || result?.dock !== "member" || result?.phase !== "analysis"
        || !result?.data?.core?.member?.id || result?.data?.user?.accountId !== accountId
        || result.data.core.configuredModules?.memberPortal !== true) return null;
      return { accountId: result.data.user.accountId };
    } catch (error) {
      check();
      if ([403, 404, 409, 410, 423, 503].includes(Number(error.status))) return null;
      throw error;
    }
  }

  async function submitNativeStueberl(file, metadata, signal, check) {
    const access = await nativeStueberlAccess(signal, check);
    if (!access) throw failure("DASHBOARD_SUBMISSION_UNAVAILABLE", "Die Belegeinreichung in Stüberl ist für dieses Konto derzeit nicht freigegeben.", 403);
    if (links.get(file.id)?.receiptId) throw failure("DASHBOARD_KONTOR_HANDOFF_PENDING", "Für diese Datei wurde bereits eine Übergabe an Kontor begonnen. Bitte prüfe dort zuerst den Einreichungsstand.", 409);
    let result;
    try {
      result = await secureRequest(`${STUEBERL_MEMBER}/receipts`, {
        token, signal, method: "POST", headers: { "Idempotency-Key": requestKey() },
        body: { fileId: file.id, issuer: metadata.vendor, receiptDate: metadata.receiptDate,
          amountCents: Math.round(Number(metadata.amount) * 100), receiptNo: metadata.receiptNumber || undefined, note: metadata.reason },
      });
    } catch (error) {
      const code = error?.code || error?.data?.code;
      if (code === "RECEIPT_ALREADY_SUBMITTED") throw failure(code, "Dieser Beleg wurde bereits bei Stüberl eingereicht.", 409);
      if (code === "RECEIPT_ARCHIVE_FILE_NOT_OWNED") throw failure(code, "Bei Stüberl können nur eigene, freigegebene Archivbelege eingereicht werden.", 403);
      throw error;
    }
    check();
    const receipt = result?.receipt;
    if (result?.ok === false || !receipt?.id || receipt.fileId !== file.id || receipt.createdByAccountId !== access.accountId) {
      throw failure("DASHBOARD_STUEBERL_RECEIPT_RESPONSE_INVALID", result?.message || "Stüberl hat den gespeicherten Beleg nicht bestätigt.", 502);
    }
    // FinanceReceipt does not expose a review-state enum or an own receipt list.
    // Confirm only the returned persisted record, not an invented workflow state.
    return { target: "stueberl", receipt, status: null, statusLabel: "Beleg bei Stüberl gespeichert", processingStatusAvailable: false };
  }

  async function listAll(signal, check, firstPage) {
    const submissions = [];
    const seen = new Set();
    let page = firstPage || await listPage(signal);
    for (let pages = 0; ; pages++) {
      check();
      submissions.push(...page.submissions);
      if (!page.next) return { ...page, submissions, next: null };
      if (pages >= 199 || typeof page.next !== "string" || seen.has(page.next)) {
        throw failure("DASHBOARD_SUBMISSIONS_PAGE_INVALID", "Die Einreichungsübersicht konnte nicht vollständig geladen werden.", 502);
      }
      seen.add(page.next);
      page = await listPage(signal, page.next);
    }
  }

  function statesFor(submissions) {
    const byReceipt = new Map(submissions.map(row => [row.sourceReceiptId, row]));
    const statesByFileId = Object.create(null);
    for (const link of links.values()) {
      const row = byReceipt.get(link.receiptId);
      if (!row) continue;
      const target = row.recipient === "STUEBERL" ? "stueberl" : "kontor";
      statesByFileId[link.fileId] = statusResult(row, target);
    }
    return statesByFileId;
  }

  async function loadTargets(signal) {
    return run(signal, async (activeSignal, check) => {
      let output;
      try {
        const page = await listPage(activeSignal);
        check();
        const reason = page.canSubmit ? "" : "Für die Einreichung wird ein verknüpftes Mitgliedskonto benötigt.";
        output = { targets: [
          { id: "stueberl", label: "StüberlApp", available: page.canSubmit && page.stueberlAvailable === true,
            reason: reason || (page.stueberlAvailable ? "" : "Die Stüberl-Belegprüfung ist derzeit nicht freigegeben oder verfügbar.") },
          { id: "kontor", label: "KontorApp", available: page.canSubmit, reason },
        ], submissions: page.submissions, statesByFileId: statesFor(page.submissions), next: page.next || null };
      } catch (error) {
        check();
        if (![403, 404, 409, 410, 423, 503].includes(Number(error.status))) throw error;
        const reason = Number(error.status) === 403 ? "Für diese Einreichung fehlt die Freigabe in Kontor."
          : "Die Belegeinreichung in Kontor ist derzeit nicht verfügbar.";
        output = { targets: ["stueberl", "kontor"].map(id => ({ id, label: id === "stueberl" ? "StüberlApp" : "KontorApp", available: false, reason })),
          submissions: [], statesByFileId: {}, next: null, unavailableReason: reason };
      }
      if (!output.targets.find(target => target.id === "stueberl")?.available
        && await nativeStueberlAccess(activeSignal, check)) {
        output.targets = output.targets.map(target => target.id === "stueberl"
          ? { ...target, available: true, reason: "", workflow: "native-stueberl", processingStatusAvailable: false } : target);
      }
      return output;
    });
  }

  async function loadSubmissionStates(signal) {
    return run(signal, async (activeSignal, check) => {
      try {
        const result = await listAll(activeSignal, check);
        return { submissions: result.submissions, statesByFileId: statesFor(result.submissions) };
      } catch (error) {
        check();
        if (![403, 404, 409, 410, 423, 503].includes(Number(error.status))) throw error;
        return { submissions: [], statesByFileId: {}, unavailableReason: "Der Bearbeitungsstand in Kontor ist derzeit nicht verfügbar." };
      }
    });
  }

  async function submitDocument(file, target, values, { signal } = {}) {
    if (!["stueberl", "kontor"].includes(target)) throw failure("DASHBOARD_SUBMISSION_TARGET_INVALID", "Bitte einen verfügbaren Empfänger auswählen.");
    if (!file?.id) throw failure("DASHBOARD_SUBMISSION_FILE_REQUIRED", "Bitte eine gespeicherte Datei auswählen.");
    if (pending.has(file.id)) throw failure("DASHBOARD_SUBMISSION_BUSY", "Diese Datei wird bereits eingereicht.", 409);
    const metadata = dashboardReceiptMetadata(values);
    const fileName = receiptName(file);
    if (Number(file.sizeBytes || file.sizeInBytes || 0) > MAX_RECEIPT_BYTES) {
      throw failure("DASHBOARD_SUBMISSION_FILE_TOO_LARGE", "Kontor nimmt für diese Auslage Originalbelege bis zu 8 MB entgegen.", 413);
    }
    pending.add(file.id);
    try {
      return await run(signal, async (activeSignal, check) => {
        let snapshot;
        try { snapshot = await listPage(activeSignal); }
        catch (error) {
          check();
          if (target !== "stueberl" || stueberlInstalled !== true || ![403, 404, 409, 410, 423, 503].includes(Number(error.status))) throw error;
        }
        check();
        if (target === "stueberl" && (!snapshot?.canSubmit || snapshot.stueberlAvailable !== true) && stueberlInstalled === true) {
          return submitNativeStueberl(file, metadata, activeSignal, check);
        }
        if (!snapshot?.canSubmit || target === "stueberl" && snapshot.stueberlAvailable !== true) {
          throw failure("DASHBOARD_SUBMISSION_UNAVAILABLE", "Dieser Empfänger ist für die Einreichung derzeit nicht freigegeben.", 403);
        }
        const recipient = target === "stueberl" ? "STUEBERL" : "CLUB";
        const stamp = await metadataStamp(metadata);
        check();
        let link = links.get(file.id);
        if (link?.receiptId) {
          const all = await listAll(activeSignal, check, snapshot);
          const prior = all.submissions.find(row => row.sourceReceiptId === link.receiptId);
          if (prior) {
            if (prior.recipient !== recipient) throw failure("DASHBOARD_SUBMISSION_RECIPIENT_CONFLICT", "Dieser Beleg wurde bereits bei einem anderen Bereich eingereicht.", 409);
            return statusResult(prior, target);
          }
        }
        if (link?.receiptId && stamp && link.stamp !== stamp) {
          const { reason, ...receipt } = metadata;
          const updated = await secureRequest(`${KONTOR_BASE}/receipts/${encodeURIComponent(link.receiptId)}`, {
            token, signal: activeSignal, method: "PATCH", headers: { "Idempotency-Key": requestKey() },
            body: { ...receipt, revision: link.revision },
          });
          check();
          if (updated?.ok === false || updated?.receipt?.id !== link.receiptId || !Number.isSafeInteger(updated.receipt.revision) || updated.receipt.revision < 1) throw failure("DASHBOARD_RECEIPT_RESPONSE_INVALID", "Der gespeicherte Belegstand konnte nicht bestätigt werden.", 502);
          link = { ...link, receiptId: updated.receipt.id, revision: updated.receipt.revision, stamp };
          remember(link);
        }
        if (!link?.receiptId) {
          const blob = await secureRequest(`${ARCHIVE_BASE}/files/${encodeURIComponent(file.id)}/download`, { token, signal: activeSignal, responseType: "blob" });
          check();
          if (!(blob instanceof Blob) || !blob.size || blob.size > MAX_RECEIPT_BYTES) throw failure("DASHBOARD_RECEIPT_BLOB_INVALID", "Der Originalbeleg fehlt oder überschreitet die Grenze von 8 MB.", 413);
          const dataBase64 = await base64(blob, activeSignal);
          check();
          link = link && link.stamp === stamp ? link : { fileId: file.id, stamp, requestKey: requestKey() };
          remember(link);
          const { reason, ...receipt } = metadata;
          const created = await secureRequest(`${KONTOR_BASE}/receipts`, {
            token, signal: activeSignal, method: "POST", headers: { "Idempotency-Key": link.requestKey },
            body: { ...receipt, file: { fileName, dataBase64 } },
          });
          check();
          if (created?.ok === false || !created?.receipt?.id || !Number.isSafeInteger(created.receipt.revision) || created.receipt.revision < 1) throw failure("DASHBOARD_RECEIPT_RESPONSE_INVALID", "Kontor hat den gespeicherten Originalbeleg nicht bestätigt.", 502);
          link = { ...link, receiptId: created.receipt.id, revision: created.receipt.revision };
          remember(link);
        }
        check();
        const result = await secureRequest(`${KONTOR_BASE}/expense-submissions`, {
          token, signal: activeSignal, method: "POST", headers: { "Idempotency-Key": `${link.requestKey}-${recipient.toLowerCase()}` },
          body: { receiptId: link.receiptId, receiptRevision: link.revision, reason: metadata.reason, recipient },
        });
        check();
        if (result?.ok === false || result?.submission?.sourceReceiptId !== link.receiptId || result.submission.recipient !== recipient) {
          throw failure("DASHBOARD_SUBMISSION_RESPONSE_INVALID", "Die Einreichungsbestätigung gehört nicht zum ausgewählten Beleg oder Empfänger.", 502);
        }
        return statusResult(result.submission, target);
      });
    } finally { pending.delete(file.id); }
  }

  return Object.freeze({ loadTargets, submitDocument, loadSubmissionStates, dispose: () => lifetime.abort() });
}
