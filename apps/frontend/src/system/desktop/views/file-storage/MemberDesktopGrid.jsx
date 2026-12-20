import { useEffect, useId, useRef, useState } from "react";

import {
  desktopStorageKey,
  moveDesktopItem,
  normalizeDesktopOrder,
  readDesktopLayout,
  saveDesktopLayout,
} from "./memberDesktopLayout.js";

export default function MemberDesktopGrid({ items, ownerKey, folderKey, arrangeable = true, onPersistenceChange, onItemDrop, dragFromContent = false, ariaLabel = "Ordner und Dateien" }) {
  const gridRef = useRef(null);
  const dragRef = useRef(null);
  const helpId = useId();
  const suppressClickRef = useRef(null);
  const storageKey = arrangeable ? desktopStorageKey(ownerKey, folderKey) : null;
  const [layout, setLayout] = useState(() => ({ key: storageKey, ...readDesktopLayout(storageKey) }));
  const [drag, setDrag] = useState(null);
  const [announcement, setAnnouncement] = useState("");
  const ids = items.map((item) => item.id);
  const currentLayout = layout.key === storageKey ? layout : { key: storageKey, ...readDesktopLayout(storageKey) };
  const order = normalizeDesktopOrder(currentLayout.order, ids);
  const itemMap = new Map(items.map((item) => [item.id, item]));

  useEffect(() => {
    setLayout({ key: storageKey, ...readDesktopLayout(storageKey) });
    dragRef.current = null;
    setDrag(null);
    setAnnouncement("");
  }, [storageKey]);

  useEffect(() => {
    if (arrangeable) onPersistenceChange?.(currentLayout.persistent);
  }, [arrangeable, currentLayout.persistent, onPersistenceChange]);

  function moveItem(itemId, targetIndex) {
    const next = moveDesktopItem(order, itemId, targetIndex);
    if (next === order) return;
    const persistent = saveDesktopLayout(storageKey, next);
    setLayout({ key: storageKey, order: next, persistent });
    setAnnouncement(`${itemMap.get(itemId)?.title || "Symbol"} an Position ${next.indexOf(itemId) + 1} von ${next.length}.`);
  }

  function pointerDown(event, itemId, source = "grip") {
    if (event.button !== 0 || !event.isPrimary) return;
    if (source === "grip") {
      event.preventDefault();
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    dragRef.current = { id: itemId, source, pointerId: event.pointerId, x: event.clientX, y: event.clientY, active: false, target: itemId };
  }

  function pointerMove(event) {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (!active.active && Math.hypot(event.clientX - active.x, event.clientY - active.y) < 6) return;
    event.preventDefault();
    if (!active.active && active.source === "content") event.currentTarget.setPointerCapture?.(event.pointerId);
    active.active = true;
    const candidates = Array.from(gridRef.current?.children || []);
    const gridBounds = gridRef.current?.getBoundingClientRect();
    const inside = gridBounds && event.clientX >= gridBounds.left && event.clientX <= gridBounds.right
      && event.clientY >= gridBounds.top && event.clientY <= gridBounds.bottom;
    let target = null;
    let distance = Infinity;
    if (inside) {
      for (const candidate of candidates) {
        const bounds = candidate.getBoundingClientRect();
        const nextDistance = Math.hypot(event.clientX - (bounds.left + bounds.width / 2), event.clientY - (bounds.top + bounds.height / 2));
        if (nextDistance < distance) {
          distance = nextDistance;
          target = candidate.dataset.desktopItem;
        }
      }
    }
    active.target = target;
    setDrag({ id: active.id, target });
  }

  function endPointer(event, cancelled = false) {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDrag(null);
    if (!cancelled && active.active) {
      suppressClickRef.current = { id: active.id, until: Date.now() + 400 };
      const exactTarget = Array.from(gridRef.current?.children || []).find((element) => {
        const bounds = element.getBoundingClientRect();
        return event.clientX >= bounds.left && event.clientX <= bounds.right
          && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
      })?.dataset.desktopItem;
      const consumed = onItemDrop?.(active.id, exactTarget, { clientX: event.clientX, clientY: event.clientY });
      if (!consumed && active.target) moveItem(active.id, order.indexOf(active.target));
    }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function keyDown(event, itemId) {
    const tiles = Array.from(gridRef.current?.children || []);
    const top = tiles[0]?.getBoundingClientRect().top;
    const columns = Math.max(1, tiles.filter((tile) => Math.abs(tile.getBoundingClientRect().top - top) < 2).length);
    const index = order.indexOf(itemId);
    const destinations = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      ArrowUp: index - columns,
      ArrowDown: index + columns,
      Home: 0,
      End: order.length - 1,
    };
    if (event.key === "Escape") {
      dragRef.current = null;
      setDrag(null);
      return;
    }
    if (!(event.key in destinations)) return;
    event.preventDefault();
    moveItem(itemId, destinations[event.key]);
  }

  return (
    <>
      <p className="member-file-storage-sr-only" id={helpId}>
        Symbole am Griff ziehen oder mit den Pfeiltasten, Pos1 und Ende anordnen. Dies ändert nur die Ansicht, keine Ordner oder Dateien.
      </p>
      <div className="member-desktop-grid" role="list" aria-label={ariaLabel} ref={gridRef}>
        {order.map((id) => {
          const item = itemMap.get(id);
          return (
            <div
              key={id}
              role="listitem"
              data-desktop-item={id}
              className={`member-desktop-item${drag?.id === id ? " is-dragging" : ""}${drag?.target === id && drag.id !== id ? " is-drop-target" : ""}`}
              onPointerDown={dragFromContent ? (event) => {
                if (!event.target.closest(".member-desktop-item__grip")) pointerDown(event, id, "content");
              } : undefined}
              onPointerMove={dragFromContent ? (event) => { if (dragRef.current?.source === "content") pointerMove(event); } : undefined}
              onPointerUp={dragFromContent ? (event) => { if (dragRef.current?.source === "content") endPointer(event); } : undefined}
              onPointerCancel={dragFromContent ? (event) => { if (dragRef.current?.source === "content") endPointer(event, true); } : undefined}
              onLostPointerCapture={dragFromContent ? (event) => { if (dragRef.current?.source === "content") endPointer(event, true); } : undefined}
              onClickCapture={dragFromContent ? (event) => {
                const suppressed = suppressClickRef.current;
                if (suppressed?.id === id && suppressed.until > Date.now()) {
                  suppressClickRef.current = null;
                  event.preventDefault(); event.stopPropagation();
                }
              } : undefined}
            >
              {item.content}
              {arrangeable && order.length > 1 ? (
                <button
                  type="button"
                  className="member-desktop-item__grip"
                  aria-label={`${item.title} anordnen`}
                  aria-describedby={helpId}
                  title="Ziehen oder mit Pfeiltasten anordnen"
                  onPointerDown={(event) => pointerDown(event, id)}
                  onPointerMove={pointerMove}
                  onPointerUp={endPointer}
                  onPointerCancel={(event) => endPointer(event, true)}
                  onLostPointerCapture={(event) => endPointer(event, true)}
                  onKeyDown={(event) => keyDown(event, id)}
                >
                  <span aria-hidden="true">⠿</span>
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      <p className="member-file-storage-sr-only" role="status" aria-live="polite">{announcement}</p>
    </>
  );
}
