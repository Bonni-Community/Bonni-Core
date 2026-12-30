const SCOPE = 'stueberl.bar.open-tabs';
const revision = value => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n ? BigInt(value) : null;
/** Observation is separate from application. Only a consistent owning-App
 * snapshot advances rendered data; pending event memory is bounded at 1000. */
export function createBarOpenTabsState({ fetchSnapshot, fetchDelta, onSnapshot, now = Date.now }) {
  let closed = false, online = true, epoch = 0, applied = null, observed = null;
  let pending = new Map(), running, again = false;
  const retired = new Set();
  const valid = value => value?.scope === SCOPE && typeof value.streamId === 'string' && revision(value.revision) !== null;
  function observe(value) {
    if (!valid(value) || closed || retired.has(value.streamId)) return;
    if (observed && value.streamId !== observed.streamId) { epoch++; pending.clear(); observed = value; }
    else if (!observed || revision(value.revision) > revision(observed.revision)) observed = value;
    if (value.type !== 'invalidate') { void refresh(); return; }
    if (applied && value.streamId === applied.streamId && revision(value.revision) <= revision(applied.revision)) return;
    pending.set(value.eventId, value);
    if (pending.size > 1000) { epoch++; pending.clear(); }
    void refresh();
  }
  function refresh() {
    if (closed || !online) return Promise.resolve(null);
    again = true;
    if (running) return running;
    running = (async () => {
      let rounds = 0, accepted = null;
      while (again && !closed && online && rounds++ < 4) {
        again = false;
        const started = epoch;
        if (applied && observed?.streamId === applied.streamId && revision(observed.revision) > revision(applied.revision)) {
          const delta = await fetchDelta({ streamId: applied.streamId, afterRevision: applied.revision, limit: 1000 });
          if (closed || !online || started !== epoch) { again = true; continue; }
          if (!valid(delta) || delta.reset || delta.streamId !== applied.streamId || delta.hasMore) pending.clear();
          else {
            let expected = revision(applied.revision) + 1n;
            for (const event of delta.events ?? []) if (!valid(event) || event.streamId !== applied.streamId || revision(event.revision) !== expected++) { pending.clear(); break; }
          }
        }
        const snapshot = await fetchSnapshot();
        if (closed || !online || started !== epoch) { again = !closed && online; continue; }
        if (!valid(snapshot) || snapshot.type !== 'snapshot' || !Number.isFinite(Date.parse(snapshot.validUntil)) || Date.parse(snapshot.validUntil) <= now()) throw Error('REALTIME_SNAPSHOT_INVALID');
        if (retired.has(snapshot.streamId)) { again = true; continue; }
        if (observed && snapshot.streamId !== observed.streamId) { pending.clear(); observed = { scope: SCOPE, streamId: snapshot.streamId, revision: snapshot.revision }; }
        if (applied && snapshot.streamId !== applied.streamId) { retired.add(applied.streamId); if (retired.size > 8) retired.delete(retired.values().next().value); pending.clear(); applied = null; }
        if (observed && revision(snapshot.revision) < revision(observed.revision)) { again = true; continue; }
        if (applied && snapshot.streamId === applied.streamId && revision(snapshot.revision) < revision(applied.revision)) { again = true; continue; }
        applied = { scope: SCOPE, streamId: snapshot.streamId, revision: snapshot.revision }; observed = applied;
        for (const [id, event] of pending) if (event.streamId !== applied.streamId || revision(event.revision) <= revision(applied.revision)) pending.delete(id);
        accepted = snapshot; onSnapshot(snapshot);
      }
      return again ? null : accepted;
    })().finally(() => { running = undefined; });
    void running.catch(() => {});
    return running;
  }
  return { observe, refresh,
    offline() { online = false; epoch++; pending.clear(); },
    online() { if (closed) return Promise.resolve(null); online = true; epoch++; return refresh(); },
    close() { closed = true; epoch++; pending.clear(); },
    inspect: () => ({ applied, observed, buffered: pending.size, closed, online }),
  };
}
