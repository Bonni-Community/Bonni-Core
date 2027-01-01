import { cloneElement, isValidElement, useLayoutEffect, useRef, useState } from "react";
import MemberDesktopGrid from "./MemberDesktopGrid.jsx";
import { normalizeExplorerViewMode } from "./useExplorerViewMode.js";
import "./ExplorerItemsView.css";

const LIST_ROW_HEIGHT = 21;

function TileMetadata({ item }) {
  return <div className="explorer-tile__metadata">
    <span>{item.typeLabel || "Datei"}</span>
    {item.sizeLabel && item.sizeLabel !== "—" && <span>{item.sizeLabel}</span>}
  </div>;
}

function tileContent(item, preview = false) {
  const metadata = <TileMetadata item={item} />;
  if (preview && isValidElement(item.content) && typeof item.content.type === "string") {
    return cloneElement(item.content, {
      key: item.id,
      className: `${item.content.props.className || ""} explorer-tile__content`,
    }, item.content.props.children, metadata);
  }
  return <div className="explorer-tile__content">{item.content}{metadata}</div>;
}

/** Preserve each surface's original interactive content and file actions. */
export default function ExplorerItemsView({ viewMode, items = [], tilesContent, ...gridProps }) {
  const mode = normalizeExplorerViewMode(viewMode);
  const listRef = useRef(null);
  const [listRows, setListRows] = useState(1);

  useLayoutEffect(() => {
    if (mode !== "list") return undefined;
    const node = listRef.current;
    const parent = node?.closest(".member-file-storage__content") || node?.parentElement;
    if (!node || !parent) return undefined;
    const view = node.ownerDocument?.defaultView || globalThis.window;
    function measure() {
      const parentRect = parent.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      const padding = Number.parseFloat(view?.getComputedStyle(parent).paddingBottom || "0") || 0;
      const top = nodeRect.top - parentRect.top + parent.scrollTop;
      // Leave space for the horizontal scrollbar. The list grows by columns,
      // never by rows extending below the Explorer's visible content area.
      const available = Math.max(LIST_ROW_HEIGHT, parent.clientHeight - top - padding - 16);
      setListRows(Math.max(1, Math.floor(available / LIST_ROW_HEIGHT)));
    }
    measure();
    const Observer = view?.ResizeObserver || globalThis.ResizeObserver;
    const observer = Observer ? new Observer(measure) : null;
    observer?.observe(parent);
    view?.addEventListener("resize", measure);
    return () => { observer?.disconnect(); view?.removeEventListener("resize", measure); };
  }, [mode, items.length]);

  if (mode === "tiles") {
    const grid = tilesContent && isValidElement(tilesContent)
      ? cloneElement(tilesContent, {}, items.map(item => tileContent(item, true)))
      : <MemberDesktopGrid {...gridProps} items={items.map(item => ({ ...item, content: tileContent(item) }))} />;
    return <div className="explorer-items explorer-items--tiles" data-explorer-view="tiles">{grid}</div>;
  }

  const details = mode === "details";
  return <div className={`explorer-items explorer-items--${mode}`} role={details ? "table" : "list"}
    ref={listRef} style={details ? undefined : { "--explorer-list-rows": listRows }}
    aria-label={gridProps.ariaLabel || "Ordner und Dateien"} data-explorer-view={mode}>
    {details && <div className="explorer-items__header" role="row">
      {["Name", "Größe", "Typ", "Geändert am"].map(label => <span key={label} role="columnheader">{label}</span>)}
    </div>}
    {items.map(item => <div className="explorer-items__row" role={details ? "row" : "listitem"} key={item.id}>
      <div className="explorer-items__identity" role={details ? "cell" : undefined}>{item.content}</div>
      {details && <>
        <span className="explorer-items__size" role="cell">{item.sizeLabel || "—"}</span>
        <span className="explorer-items__type" role="cell">{item.typeLabel || "—"}</span>
        <span className="explorer-items__modified" role="cell">{item.modifiedLabel || "—"}</span>
      </>}
    </div>)}
  </div>;
}
