import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

export default function ExplorerMenubar({ menus = [], resetKey }) {
  const id = useId();
  const rootRef = useRef(null);
  const triggers = useRef(new Map());
  const panels = useRef(new Map());
  const pendingFocus = useRef(null);
  const [openId, setOpenId] = useState(null);
  const [activeIndex, setActiveIndex] = useState(0);

  function close(restoreFocus = false) {
    pendingFocus.current = null;
    if (restoreFocus) triggers.current.get(openId)?.focus();
    setOpenId(null);
  }

  useEffect(() => {
    pendingFocus.current = null;
    setOpenId(null);
  }, [resetKey]);

  useEffect(() => {
    if (!openId) return undefined;
    function dismiss(event) {
      if (!rootRef.current?.contains(event.target)) setOpenId(null);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [openId]);

  useLayoutEffect(() => {
    const request = pendingFocus.current;
    if (!request || request.id !== openId) return;
    pendingFocus.current = null;
    const panel = panels.current.get(openId);
    const items = [...(panel?.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]') || [])]
      .filter((item) => !item.disabled);
    (request.last ? items.at(-1) : items[0])?.focus();
    if (!items.length) panel?.focus();
  }, [openId]);

  function open(index, last = false) {
    const menu = menus[index];
    if (!menu) return;
    setActiveIndex(index);
    pendingFocus.current = { id: menu.id, last };
    if (openId === menu.id) {
      const items = [...(panels.current.get(menu.id)?.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]') || [])]
        .filter((item) => !item.disabled);
      (last ? items.at(-1) : items[0])?.focus();
      pendingFocus.current = null;
    } else setOpenId(menu.id);
  }

  function moveBar(index, next, expanded) {
    const destination = (next + menus.length) % menus.length;
    if (!menus[destination]) return;
    setActiveIndex(destination);
    triggers.current.get(menus[destination].id)?.focus();
    if (expanded) open(destination);
  }

  function triggerKey(event, index) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      open(index, event.key === "ArrowUp");
    } else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? menus.length - 1
        : index + (event.key === "ArrowRight" ? 1 : -1);
      moveBar(index, next, Boolean(openId));
    } else if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "Tab") close();
  }

  function panelKey(event, index) {
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const items = [...event.currentTarget.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]')]
        .filter((item) => !item.disabled);
      if (!items.length) return;
      const current = items.indexOf(document.activeElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : current < 0 ? (event.key === "ArrowDown" ? 0 : items.length - 1)
          : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      moveBar(index, index + (event.key === "ArrowRight" ? 1 : -1), true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "Tab") close();
  }

  return (
    <nav className="member-explorer-menubar" role="menubar" aria-label="Dateimenü" ref={rootRef}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
      }}>
      {menus.map((menu, index) => {
        const expanded = openId === menu.id;
        const triggerId = `${id}-${menu.id}-trigger`;
        const panelId = `${id}-${menu.id}-panel`;
        return <div className="member-explorer-menu" key={menu.id} role="none">
          <button type="button" className="member-explorer-menu__trigger" role="menuitem"
            id={triggerId} aria-haspopup="menu" aria-expanded={expanded} aria-controls={panelId}
            tabIndex={index === Math.min(activeIndex, menus.length - 1) ? 0 : -1}
            ref={(element) => { if (element) triggers.current.set(menu.id, element); else triggers.current.delete(menu.id); }}
            onFocus={() => setActiveIndex(index)} onKeyDown={(event) => triggerKey(event, index)}
            onClick={() => expanded ? close(true) : open(index)}>
            {menu.label}
          </button>
          {expanded && <div className="member-explorer-menu__panel" role="menu" id={panelId}
            aria-labelledby={triggerId} tabIndex={-1} onKeyDown={(event) => panelKey(event, index)}
            ref={(element) => { if (element) panels.current.set(menu.id, element); else panels.current.delete(menu.id); }}>
            {menu.items.map((item) => <button type="button" className="member-explorer-menu__item"
              key={item.id} role={item.radioGroup ? "menuitemradio" : typeof item.checked === "boolean" ? "menuitemcheckbox" : "menuitem"}
              aria-checked={typeof item.checked === "boolean" ? item.checked : undefined}
              disabled={item.disabled} tabIndex={-1}
              onClick={() => { close(true); item.onSelect?.(); }}>
              <span className="member-explorer-menu__check" aria-hidden="true">{item.checked ? "✓" : ""}</span>
              <span>{item.label}</span>
            </button>)}
          </div>}
        </div>;
      })}
    </nav>
  );
}
