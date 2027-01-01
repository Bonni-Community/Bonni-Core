interface Entry {
  tone: string;
  line: string;
  message: string;
  moduleId?: string;
  timestamp?: string;
  level?: string;
  metadata?: Record<string, unknown>;
}
export type Diagnostic = Entry & { tone: "error" | "warning" };
export type DiagnosticRow = Diagnostic & { occurrences: number; firstSeen?: string };

function identifier(entry: Entry) {
  const id = entry.metadata?.requestId;
  return typeof id === "string" && id && !id.startsWith("[") ? id : undefined;
}

// The request logger uses INFO for failed responses too. A matching error
// already describes that request, so use the HTTP record only as context.
export function diagnosticEntries(entries: readonly Entry[]): Diagnostic[] {
  const reported = new Set<string>();
  const responses = new Map<string, Entry>();
  for (const entry of entries) {
    const id = identifier(entry);
    if (!id) continue;
    if (entry.tone === "error") reported.add(id);
    if (entry.message === "HTTP request") responses.set(id, entry);
  }
  const result: Diagnostic[] = [];
  for (const entry of entries) {
    const id = identifier(entry);
    const { tone, metadata } = entry;
    if (tone === "error" || tone === "warning") {
      const http = tone === "error" && id ? responses.get(id) : undefined;
      if (http && http !== entry) {
        const { method, path, statusCode } = http.metadata ?? {};
        result.push({ ...entry, tone, moduleId: entry.moduleId ?? http.moduleId,
          metadata: { method, path, statusCode, ...metadata } });
      } else result.push({ ...entry, tone });
      continue;
    }
    const status = metadata?.statusCode;
    if (entry.message === "HTTP request" && typeof status === "number" && Number.isInteger(status)
        && status >= 400 && status < 600 && !(id && reported.has(id))) {
      result.push({ ...entry, tone: status >= 500 ? "error" : "warning" });
    } else if (!entry.timestamp && /^\[(?:WARN|WARNING)\](?:\s|$)/u.test(entry.line)) {
      result.push({ ...entry, tone: "warning" });
    }
  }
  return result;
}

// Group matching, already sanitised messages in this snapshot only. Different
// timestamps, request IDs and durations do not change the displayed problem.
export function groupDiagnostics(entries: readonly Diagnostic[]): DiagnosticRow[] {
  const rows = new Map<string, DiagnosticRow>();
  for (const entry of entries) {
    const m = entry.metadata ?? {};
    const key = JSON.stringify([entry.tone, entry.level, entry.moduleId, m.moduleId, m.module,
      entry.message, m.code, m.errorCode, m.phase, m.workflow, m.method, m.path, m.statusCode,
      m.column, m.schemaIssues, m.error]);
    const prior = rows.get(key);
    if (prior) rows.delete(key); // keep chronological order of last occurrences
    rows.set(key, { ...entry, firstSeen: prior?.firstSeen ?? entry.timestamp, occurrences: (prior?.occurrences ?? 0) + 1 });
  }
  return [...rows.values()];
}

export function diagnosticSource(entry: Entry, name?: string) {
  return name || entry.moduleId || (entry.metadata?.module === "auth" ? "Anmeldung" : "Bonni Core");
}
