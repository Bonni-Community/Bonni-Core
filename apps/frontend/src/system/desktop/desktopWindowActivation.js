// Shared, non-sensitive UI state for Core desktop and Core-owned program windows.
// No account, token, grant, URL or application data is stored in this registry.
let sequence = 20;
let active = Object.freeze({ id: "", zIndex: sequence });
const history = [];
const listeners = new Set();

function publish(id) {
  active = Object.freeze({ id, zIndex: ++sequence });
  for (const listener of [...listeners]) listener(active);
  return active.zIndex;
}

export function activateDesktopWindow(id) {
  if (typeof id !== "string" || !id || id.length > 200) return active.zIndex;
  const previous = history.indexOf(id);
  if (previous !== -1) history.splice(previous, 1);
  history.push(id);
  return publish(id);
}

export function releaseDesktopWindowActivation(id) {
  const previous = history.indexOf(id);
  if (previous !== -1) history.splice(previous, 1);
  if (active.id === id) publish(history.at(-1) || "");
}

export function subscribeDesktopWindowActivation(listener) {
  if (typeof listener !== "function") return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDesktopWindowActivation() { return active; }
