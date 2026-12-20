import { useEffect, useId, useRef } from "react";

export default function Modal({ title, children, onClose, busy = false }) {
  const titleId = useId(), container = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    (container.current?.querySelector("[data-autofocus]") || container.current)?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  return <div className="bc-backdrop" onClick={event => { if (!busy && event.target === event.currentTarget) onClose(); }}>
    <div ref={container} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} className="bc-dialog" onKeyDown={event => {
      if (event.key === "Escape" && !busy) onClose();
      if (event.key !== "Tab") return;
      const focusable = [...container.current.querySelectorAll("button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex='0']")];
      if (!focusable.length) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === focusable[0] || document.activeElement === container.current)) { event.preventDefault(); focusable.at(-1).focus(); }
      else if (!event.shiftKey && document.activeElement === focusable.at(-1)) { event.preventDefault(); focusable[0].focus(); }
    }}>
      <div className="bc-dialog-title"><h2 id={titleId}>{title}</h2><button className="bc-circle" aria-label="Schließen" disabled={busy} onClick={onClose}>×</button></div>
      {children}
    </div>
  </div>;
}
