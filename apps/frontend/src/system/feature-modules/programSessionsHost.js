import { activateDesktopWindow, getDesktopWindowActivation, releaseDesktopWindowActivation,
  subscribeDesktopWindowActivation } from '../desktop/desktopWindowActivation.js';
import { clampWindowRect, resizeWindowRect } from '../desktop/views/desktop/desktopWindowGeometry.js';

export const PROGRAM_SESSION_CAPABILITY = Object.freeze({ version: 1 });
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const BOOTSTRAP = /^\/api\/addons\/docker\/viewer\/([A-Za-z0-9][A-Za-z0-9_-]{0,95})$/;
const DIRECTIONS = ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw'];

export function programSessionBootstrapPath(value) {
  return typeof value === 'string' && BOOTSTRAP.test(value) ? value : '';
}
export function programSessionViewerPath(session) {
  return typeof session === 'string' && SESSION.test(session)
    ? `/program-runtime/sessions/${session}/vnc.html?autoconnect=1&resize=remote&path=program-runtime/sessions/${session}/websockify`
    : '';
}
function secureCoreOrigin(location) {
  try {
    const url = new URL(location?.href || location?.origin || '');
    return url.protocol === 'https:' && !url.username && !url.password ? url.origin : '';
  } catch { return ''; }
}
export const clampProgramWindowRectangle = clampWindowRect;
export const resizeProgramWindowRectangle = resizeWindowRect;
function programTitle(value) {
  return typeof value === 'string' && value.trim() && value.length <= 100 && !/[\u0000-\u001f\u007f]/u.test(value)
    ? value.trim() : 'Bonni Programm';
}

/** Core-owned windows. The opaque add-on never receives a Core token or a grant. */
export function createProgramSessionsHost({
  moduleId, getToken, document: documentValue = globalThis.document,
  location: locationValue = globalThis.location || documentValue?.location,
  fetch: fetchValue = globalThis.fetch,
  setInterval: interval = globalThis.setInterval, clearInterval: cancelInterval = globalThis.clearInterval,
}) {
  const document = documentValue, browser = document.defaultView;
  const coreOrigin = secureCoreOrigin(locationValue);
  const windows = new Map();
  let disposed = false, attachment = null, fallbackTaskbar, drag = null;
  let activeId = getDesktopWindowActivation().id;
  const style = (element, value) => Object.assign(element.style, value);
  const idFor = id => `program:${id}`;

  function bounds() {
    const rect = attachment?.workspace.getBoundingClientRect();
    return { width: Math.max(1, rect?.width || browser?.innerWidth || 1024),
      height: Math.max(1, rect?.height || Math.max(1, (browser?.innerHeight || 768) - 48)) };
  }
  function initialRectangle() {
    const area = bounds(), offset = (windows.size % 5) * 24;
    return clampProgramWindowRectangle({ x: 24 + offset, y: 20 + offset,
      width: Math.min(760, area.width * .82), height: Math.min(560, area.height * .82) }, area);
  }
  function draw(value) {
    const area = bounds();
    value.rect = clampProgramWindowRectangle(value.rect, area);
    const rect = value.maximized ? { x: 0, y: 0, width: area.width, height: area.height } : value.rect;
    style(value.root, { position: attachment ? 'absolute' : 'fixed', inset: 'auto',
      left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px`,
      zIndex: String(attachment ? value.zIndex : 2147000000 + Math.min(value.zIndex, 400000)),
      display: value.minimized ? 'none' : 'flex', borderColor: activeId === idFor(value.id) ? '#e5b15f' : '#c9955360',
      borderRadius: value.maximized ? '0' : '10px' });
    value.root.hidden = value.minimized;
    value.root.classList.toggle('is-active', activeId === idFor(value.id) && !value.minimized);
    value.root.classList.toggle('is-maximized', value.maximized);
    value.task.classList.toggle('is-active', activeId === idFor(value.id) && !value.minimized);
    value.task.setAttribute('aria-pressed', String(activeId === idFor(value.id) && !value.minimized));
    if (!attachment) value.task.style.borderColor = activeId === idFor(value.id) && !value.minimized ? '#e5b15f' : '#ffffff35';
    for (const handle of value.handles) handle.hidden = value.maximized;
    updateControl(value.maximizeButton, value.maximized ? 'Wiederherstellen' : 'Maximieren', value.maximized ? 'restore' : 'maximize');
  }
  function drawAll() { for (const value of windows.values()) draw(value); }
  const unsubscribeActivation = subscribeDesktopWindowActivation(({ id, zIndex }) => {
    activeId = id;
    for (const value of windows.values()) {
      if (id === idFor(value.id)) value.zIndex = zIndex;
      draw(value);
    }
  });
  function activate(value, focus = false) {
    if (disposed || windows.get(value.id) !== value) return;
    if (value.token && value.token !== getToken?.()) { close(value.id); return; }
    value.zIndex = activateDesktopWindow(idFor(value.id));
    if (focus) value.root.focus();
  }
  function restore(value) {
    if (disposed || windows.get(value.id) !== value) return false;
    if (value.token && value.token !== getToken?.()) { close(value.id); return false; }
    value.minimized = false; draw(value); activate(value, true); return true;
  }
  function minimize(value) {
    value.minimized = true; draw(value); releaseDesktopWindowActivation(idFor(value.id)); value.task.focus();
  }
  function maximize(value) {
    if (drag?.value === value) finishGesture();
    value.maximized = !value.maximized; draw(value); activate(value);
  }
  function fallbackTasks() {
    if (!fallbackTaskbar) {
      fallbackTaskbar = document.createElement('div'); fallbackTaskbar.setAttribute('aria-label', 'Bonni Programmfenster');
      style(fallbackTaskbar, { position: 'fixed', bottom: '8px', left: '12px', right: '12px', display: 'flex',
        alignItems: 'center', minHeight: '32px', gap: '5px', overflowX: 'auto', zIndex: '2147400001' });
      document.body.append(fallbackTaskbar);
    }
    return fallbackTaskbar;
  }
  function mount(value) {
    function moveTo(parent, node) {
      if (node.parentElement === parent) return;
      // Modern browsers preserve the live noVNC browsing context with an atomic
      // DOM move. Older clients reconnect the same viewer; the program itself
      // is never stopped by moving between the desktop and its fallback host.
      if (node.isConnected && parent.isConnected && typeof parent.moveBefore === 'function') {
        parent.moveBefore(node, null);
      } else parent.append(node);
    }
    moveTo(attachment?.workspace || document.body, value.root);
    moveTo(attachment?.tasks || fallbackTasks(), value.task);
    if (attachment && fallbackTaskbar) { fallbackTaskbar.remove(); fallbackTaskbar = undefined; }
    draw(value);
  }
  function close(id) {
    const value = windows.get(id); if (!value) return;
    if (drag?.value === value) finishGesture();
    windows.delete(id); cancelInterval(value.renewal); value.controller?.abort(); value.root.remove(); value.task.remove();
    releaseDesktopWindowActivation(idFor(id));
    if (!windows.size) { fallbackTaskbar?.remove(); fallbackTaskbar = undefined; }
    if (!windows.size && value.previousFocus?.isConnected && !value.previousFocus.closest?.('[hidden]')) value.previousFocus.focus?.();
  }
  function closeAll() { for (const id of [...windows.keys()]) close(id); }
  function makeButton(label, work) {
    const element = document.createElement('button'); element.type = 'button'; element.textContent = label;
    style(element, { minHeight: '28px', height: '28px', border: '1px solid #ffffff35', borderRadius: '6px',
      background: '#ffffff08', color: '#eee8de', padding: '3px 9px', cursor: 'pointer', font: 'inherit', fontSize: '12px',
      whiteSpace: 'nowrap', flexShrink: '0' });
    element.addEventListener('click', work); return element;
  }
  function updateControl(element, label, kind) {
    if (element.getAttribute('aria-label') === label) return;
    element.setAttribute('aria-label', label); element.title = label;
    element.textContent = '';
    const text = document.createElement('span'); text.textContent = label;
    style(text, { position: 'absolute', width: '1px', height: '1px', padding: '0', margin: '-1px',
      overflow: 'hidden', clip: 'rect(0, 0, 0, 0)', whiteSpace: 'nowrap', border: '0' });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 20 20'); svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.5');
    style(svg, { width: '15px', height: '15px' });
    const drawing = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    drawing.setAttribute('d', kind === 'minimize' ? 'M4 14h12' : kind === 'close' ? 'm5 5 10 10M15 5 5 15'
      : kind === 'restore' ? 'M7 4h9v9M4 7h9v9H4z' : 'M4 4h12v12H4z');
    svg.append(drawing); element.append(text, svg);
  }
  function makeControl(label, kind, work) {
    const element = makeButton('', work);
    style(element, { position: 'relative', display: 'grid', placeItems: 'center', width: '32px', height: '30px',
      padding: '0', border: '0', background: 'transparent' });
    updateControl(element, label, kind); return element;
  }
  function beginGesture(event, value, direction = '') {
    if (event.button !== 0 || event.isPrimary === false || value.maximized
      || (!direction && event.target.closest?.('button'))) return;
    event.preventDefault(); activate(value);
    const target = event.currentTarget;
    try { target.setPointerCapture?.(event.pointerId); } catch { /* Older touch clients still use document listeners. */ }
    drag = { value, direction, target, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      rect: { ...value.rect }, bounds: bounds() };
    if (value.frame) value.frame.style.pointerEvents = 'none';
  }
  function moveGesture(event) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    drag.value.rect = drag.direction ? resizeProgramWindowRectangle(drag.rect, drag.direction, dx, dy, drag.bounds)
      : clampProgramWindowRectangle({ ...drag.rect, x: drag.rect.x + dx, y: drag.rect.y + dy }, drag.bounds);
    draw(drag.value);
  }
  function finishGesture(event) {
    if (!drag || event && drag.pointerId !== event.pointerId) return;
    const previous = drag; drag = null;
    if (previous.value.frame) previous.value.frame.style.pointerEvents = '';
    try { if (previous.target.hasPointerCapture?.(previous.pointerId)) previous.target.releasePointerCapture(previous.pointerId); }
    catch { /* The owning pointer may already have been cancelled. */ }
  }
  document.addEventListener('pointermove', moveGesture);
  document.addEventListener('pointerup', finishGesture);
  document.addEventListener('pointercancel', finishGesture);
  browser?.addEventListener('resize', drawAll);
  const iframeFocus = () => {
    for (const value of windows.values()) if (value.frame === document.activeElement) { activate(value); break; }
  };
  browser?.addEventListener('blur', iframeFocus);

  function makeWindow(id, titleValue) {
    const label = programTitle(titleValue), root = document.createElement('section');
    root.className = 'bonni-program-window'; root.dataset.programWindow = id;
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'false'); root.setAttribute('aria-label', label); root.tabIndex = -1;
    style(root, { display: 'flex', flexDirection: 'column', minWidth: '0', minHeight: '0', border: '1px solid #c99553aa',
      borderRadius: '10px', overflow: 'hidden', background: '#121211', color: '#eee8de',
      boxShadow: '0 20px 70px #000b', fontFamily: 'system-ui, sans-serif', boxSizing: 'border-box' });
    const heading = document.createElement('header'); heading.className = 'bonni-program-window__titlebar';
    style(heading, { display: 'flex', alignItems: 'center', flexShrink: '0', height: '36px', gap: '3px',
      padding: '0 3px 0 10px', background: '#211d16', cursor: 'grab', touchAction: 'none', userSelect: 'none' });
    const title = document.createElement('strong'); title.textContent = label;
    style(title, { flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '13px' });
    const content = document.createElement('div');
    style(content, { flex: '1', minWidth: '0', minHeight: '0', display: 'grid', placeItems: 'center', padding: '16px' });
    content.textContent = 'Programmoberfläche wird verbunden …';
    const value = { id, root, content, title, handles: [], previousFocus: document.activeElement,
      controller: null, renewal: null, token: null, frame: null, rect: initialRectangle(), minimized: false,
      maximized: false, zIndex: 20, maximizeButton: null, task: null };
    const task = makeButton(label === 'Bonni Programm' ? 'Programm öffnen' : label, () => restore(value));
    task.className = 'member-desktop-task bonni-program-task'; task.dataset.programTask = id;
    task.setAttribute('aria-label', `${label} anzeigen`); task.title = label; value.task = task;
    const taskLabel = document.createElement('span'); taskLabel.textContent = task.textContent;
    const taskIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    taskIcon.setAttribute('viewBox', '0 0 20 20'); taskIcon.setAttribute('aria-hidden', 'true');
    taskIcon.setAttribute('fill', 'none'); taskIcon.setAttribute('stroke', 'currentColor'); taskIcon.setAttribute('stroke-width', '1.4');
    style(taskIcon, { width: '16px', height: '16px', flexShrink: '0' });
    const taskDrawing = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    taskDrawing.setAttribute('d', 'M3 3h14v11H3zM3 7h14M7 17h6M10 14v3');
    taskIcon.append(taskDrawing); task.replaceChildren(taskIcon, taskLabel);
    style(task, { display: 'flex', alignItems: 'center', gap: '6px' });
    value.maximizeButton = makeControl('Maximieren', 'maximize', () => maximize(value));
    heading.append(title, makeControl('Minimieren', 'minimize', () => minimize(value)), value.maximizeButton,
      makeControl('Ansicht schließen', 'close', () => close(id)));
    heading.addEventListener('pointerdown', event => beginGesture(event, value));
    heading.addEventListener('lostpointercapture', finishGesture);
    heading.addEventListener('dblclick', event => { if (!event.target.closest?.('button')) maximize(value); });
    root.addEventListener('pointerdown', () => activate(value), true);
    root.addEventListener('focusin', () => activate(value));
    root.append(heading, content);
    for (const direction of DIRECTIONS) {
      const handle = document.createElement('div'); handle.className = `bonni-program-resize bonni-program-resize--${direction}`;
      handle.dataset.resizeDirection = direction; handle.tabIndex = 0; handle.setAttribute('role', 'button');
      handle.setAttribute('aria-label', `${label} am Rand ${direction} vergrößern oder verkleinern`);
      style(handle, { position: 'absolute', zIndex: '4', touchAction: 'none', cursor: `${direction}-resize`,
        ...(direction.length === 2 ? { width: '14px', height: '14px' } : direction === 'n' || direction === 's'
          ? { left: '14px', right: '14px', height: '6px' } : { top: '14px', bottom: '14px', width: '6px' }),
        ...(direction.includes('n') ? { top: '0' } : {}), ...(direction.includes('s') ? { bottom: '0' } : {}),
        ...(direction.includes('e') ? { right: '0' } : {}), ...(direction.includes('w') ? { left: '0' } : {}) });
      handle.addEventListener('pointerdown', event => beginGesture(event, value, direction));
      handle.addEventListener('lostpointercapture', finishGesture);
      handle.addEventListener('keydown', event => {
        if (value.maximized || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault(); activate(value);
        const distance = event.shiftKey ? 20 : 10;
        value.rect = resizeProgramWindowRectangle(value.rect, direction,
          event.key === 'ArrowLeft' ? -distance : event.key === 'ArrowRight' ? distance : 0,
          event.key === 'ArrowUp' ? -distance : event.key === 'ArrowDown' ? distance : 0, bounds());
        draw(value);
      });
      root.append(handle); value.handles.push(handle);
    }
    windows.set(id, value); mount(value); activate(value, true); return value;
  }
  async function bootstrap(value, path, id) {
    const token = getToken?.();
    if (disposed || !coreOrigin || !token || typeof token !== 'string' || (value.token && token !== value.token)) throw new Error('Die Bonni-Sitzung wurde beendet oder geändert.');
    value.token = token; value.controller?.abort();
    const controller = new AbortController(); value.controller = controller;
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetchValue(new URL(path, coreOrigin).href, { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal, headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error('Die Programmoberfläche ist nicht mehr freigegeben oder noch nicht eingerichtet.');
      const result = await response.json();
      if (disposed || windows.get(id) !== value || getToken?.() !== token) throw new Error('Die Bonni-Sitzung wurde geändert.');
      const expected = programSessionViewerPath(id);
      if (result?.url !== expected) throw new Error('Die Programmoberfläche hat eine ungültige Adresse geliefert.');
      return new URL(expected, coreOrigin).href;
    } finally { clearTimeout(timeout); if (value.controller === controller) value.controller = null; }
  }
  function unavailable(value, message) {
    value.frame?.remove(); value.frame = null; value.content.textContent = message;
    style(value.content, { display: 'grid', placeItems: 'center', padding: '20px' });
    cancelInterval(value.renewal); value.renewal = null;
  }
  let resizeObserver;
  function detachDesktop(current) {
    if (attachment !== current) return;
    finishGesture(); resizeObserver?.disconnect(); resizeObserver = undefined;
    attachment = null;
    for (const value of windows.values()) mount(value);
  }
  return {
    attachDesktop(workspaceElement, taskbarSlotElement) {
      if (disposed || !workspaceElement || !taskbarSlotElement || workspaceElement === taskbarSlotElement
        || workspaceElement.nodeType !== 1 || taskbarSlotElement.nodeType !== 1
        || workspaceElement.ownerDocument !== document || taskbarSlotElement.ownerDocument !== document
        || !workspaceElement.isConnected || !taskbarSlotElement.isConnected) return () => {};
      if (attachment) detachDesktop(attachment);
      const current = { workspace: workspaceElement, tasks: taskbarSlotElement }; attachment = current;
      for (const value of windows.values()) mount(value);
      const Observer = browser?.ResizeObserver || globalThis.ResizeObserver;
      if (typeof Observer === 'function') { resizeObserver = new Observer(drawAll); resizeObserver.observe(workspaceElement); }
      return () => detachDesktop(current);
    },
    async open(input, options = {}) {
      const path = programSessionBootstrapPath(input);
      if (disposed || moduleId !== 'addon.docker' || !coreOrigin || !path || !getToken?.()) return false;
      const id = BOOTSTRAP.exec(path)[1];
      const existing = windows.get(id);
      if (existing) {
        // A stale task cannot revive the previous owner's viewer while the
        // surrounding React shell is still committing its session cleanup.
        if (existing.token && existing.token !== getToken?.()) { close(id); return false; }
        if (existing.frame || existing.controller) { restore(existing); return true; }
        // An explicit reopen retries an unavailable viewer for the same owner.
        // Closing the old view clears its renewal before a fresh checked GET.
        close(id);
      }
      if (windows.size >= 4) return false;
      const value = makeWindow(id, options?.title);
      try {
        const url = await bootstrap(value, path, id);
        const frame = document.createElement('iframe'); frame.src = url; frame.title = 'Persönliche Programmoberfläche'; frame.referrerPolicy = 'no-referrer';
        // Only the shipped host-side noVNC client is served here, never container HTML.
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-downloads'); frame.setAttribute('allow', 'fullscreen');
        style(frame, { width: '100%', height: '100%', border: '0', display: 'block', background: '#111' });
        frame.addEventListener('focus', () => activate(value));
        style(value.content, { padding: '0', display: 'block' }); value.content.textContent = ''; value.content.append(frame); value.frame = frame;
        value.renewal = interval(() => { void bootstrap(value, path, id).catch(() => {
          if (windows.get(id) === value) unavailable(value, 'Die Programmoberfläche ist nicht mehr freigegeben. Öffne sie erneut über Programme.');
        }); }, 120_000);
        return true;
      } catch (error) {
        if (windows.get(id) === value) unavailable(value, error?.message || 'Die Programmoberfläche konnte nicht geöffnet werden.');
        return false;
      }
    },
    closeAll,
    dispose() {
      disposed = true; closeAll(); unsubscribeActivation(); resizeObserver?.disconnect(); attachment = null;
      document.removeEventListener('pointermove', moveGesture); document.removeEventListener('pointerup', finishGesture);
      document.removeEventListener('pointercancel', finishGesture); browser?.removeEventListener('resize', drawAll);
      browser?.removeEventListener('blur', iframeFocus);
    },
  };
}
