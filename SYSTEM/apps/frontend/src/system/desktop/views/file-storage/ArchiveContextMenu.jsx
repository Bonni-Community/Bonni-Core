import { useEffect, useRef } from 'react';

export default function ArchiveContextMenu({ x, y, label, items, onClose }) {
  const menuRef = useRef(null);
  useEffect(() => {
    menuRef.current?.querySelector('button:not(:disabled)')?.focus();
    const dismiss = (event) => { if (!menuRef.current?.contains(event.target)) onClose(); };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [onClose]);
  return <div ref={menuRef} role="menu" aria-label={label} className="member-archive-context-menu"
    style={{ left: Math.max(8, Math.min(x, window.innerWidth - 300)), top: Math.max(8, Math.min(y, window.innerHeight - items.length * 44 - 20)) }}
    onKeyDown={(event) => {
      if (event.key === 'Escape' || event.key === 'Tab') { onClose(); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const buttons = [...event.currentTarget.querySelectorAll('button:not(:disabled)')];
      const current = buttons.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (current + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }}>
    {items.map((item) => <button type="button" role="menuitem" key={item.id} disabled={item.disabled}
      title={item.reason} onClick={() => { onClose(); item.action?.(); }}>{item.label}</button>)}
  </div>;
}
