import { useEffect, useId, useRef, useState } from "react";
import "./CompactFolderTree.css";

const defaultKey = node => node.path ?? node.id;
const defaultName = node => node.name;
const isFolder = node => node && typeof node === "object" && !Array.isArray(node)
  && (node.type === undefined || node.type === "folder" || node.type === "directory");
const isDisabled = node => node.disabled === true || node.unsupported === true;

function FolderIcon({ locked = false }) {
  return <svg className="member-compact-tree__icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M1.5 5.5V3.25h4l1.5 1.5h7.5v8.5h-13Zm0 0h13" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
    {locked && <g fill="#171611" stroke="currentColor" strokeWidth="1"><rect x="9.5" y="10" width="5" height="4.5" rx=".5" /><path d="M10.5 10V8.5a1.5 1.5 0 0 1 3 0V10" fill="none" /></g>}
  </svg>;
}

function FolderNode({ node, nodeKey, depth, ancestors, callbacks, selectedKey, maxDepth }) {
  const [expanded, setExpanded] = useState(false);
  const [children, setChildren] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const request = useRef(null), generation = useRef(0), mounted = useRef(false);
  const groupId = useId();
  const rawName = callbacks.current.getName(node);
  const name = typeof rawName === "string" && rawName.trim() ? rawName : "Ordner";
  const disabled = isDisabled(node);
  const expandable = depth < maxDepth && !disabled && typeof callbacks.current.loadChildren === "function"
    && (children === null || children.length > 0 || error || loading);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current++; request.current?.abort(); };
  }, []);

  async function expand() {
    if (disabled || depth >= maxDepth || typeof callbacks.current.loadChildren !== "function") return;
    request.current?.abort();
    const controller = new AbortController(), current = ++generation.current;
    request.current = controller;
    setExpanded(true); setLoading(true); setError(false);
    try {
      const result = await callbacks.current.loadChildren(node, { signal: controller.signal });
      if (!mounted.current || controller.signal.aborted || current !== generation.current) return;
      if (!Array.isArray(result) || result.length > 5000) throw new Error("FOLDER_TREE_RESPONSE_INVALID");
      const keys = new Set(ancestors); keys.add(nodeKey);
      const next = [];
      for (const child of result.filter(isFolder)) {
        const key = String(callbacks.current.getKey(child) ?? "");
        if (!key || keys.has(key)) continue;
        keys.add(key); next.push({ node: child, key });
      }
      setChildren(next);
    } catch {
      if (mounted.current && !controller.signal.aborted && current === generation.current) setError(true);
    } finally {
      if (mounted.current && !controller.signal.aborted && current === generation.current) setLoading(false);
    }
  }

  function collapse() {
    generation.current++; request.current?.abort(); request.current = null;
    setExpanded(false); setLoading(false); setError(false);
  }

  function keyDown(event) {
    if (event.key === "ArrowRight" && !expanded && expandable) { event.preventDefault(); void expand(); }
    else if (event.key === "ArrowLeft" && expanded) { event.preventDefault(); collapse(); }
  }

  return <div className="member-compact-tree__node" role="treeitem" aria-level={depth}
    aria-expanded={expandable ? expanded : undefined} aria-selected={selectedKey == null ? undefined : String(selectedKey) === nodeKey}>
    <div className="member-compact-tree__row">
      {expandable ? <button type="button" className="member-compact-tree__toggle"
        aria-label={`${name} ${expanded ? "reduzieren" : "erweitern"}`} aria-expanded={expanded} aria-controls={groupId}
        disabled={disabled} onClick={event => { event.stopPropagation(); if (expanded) collapse(); else void expand(); }}>
        <span aria-hidden="true">{expanded ? "−" : "+"}</span>
      </button> : <span className="member-compact-tree__spacer" aria-hidden="true" />}
      <button type="button" className={`member-compact-tree__label${String(selectedKey) === nodeKey ? " is-current" : ""}`}
        disabled={disabled} title={name} onKeyDown={keyDown}
        onClick={() => callbacks.current.onOpen?.(node)}
        onContextMenu={event => callbacks.current.onContextMenu?.(node, event)}>
        <FolderIcon locked={node.virtualDocuments || node.protected || node.kind === "PERSONAL" || node.kind === "DOCUMENTS"} /><span>{name}</span>
      </button>
    </div>
    {expanded && <div className="member-compact-tree__children" role="group" id={groupId} aria-busy={loading}>
      {loading && <span className="member-compact-tree__notice" role="status">Wird geladen …</span>}
      {error && <div className="member-compact-tree__error" role="status"><span>Unterordner nicht verfügbar.</span>
        <button type="button" aria-label={`${name} erneut laden`} onClick={() => void expand()}>Erneut versuchen</button></div>}
      {!loading && !error && children?.map(child => <FolderNode key={child.key} node={child.node} nodeKey={child.key}
        depth={depth + 1} ancestors={[...ancestors, nodeKey]} callbacks={callbacks} selectedKey={selectedKey} maxDepth={maxDepth} />)}
    </div>}
  </div>;
}

function TreeScope({ nodes = [], getKey = defaultKey, getName = defaultName, onOpen, loadChildren, onContextMenu, selectedKey, maxDepth = 24 }) {
  const callbacks = useRef(null);
  callbacks.current = { getKey, getName, onOpen, loadChildren, onContextMenu };
  const limit = Number.isSafeInteger(maxDepth) ? Math.min(64, Math.max(1, maxDepth)) : 24;
  const seen = new Set();
  const roots = (Array.isArray(nodes) ? nodes : []).filter(isFolder).flatMap(node => {
    const key = String(getKey(node) ?? "");
    if (!key || seen.has(key)) return [];
    seen.add(key); return [{ node, key }];
  });
  return <div className="member-compact-tree" role="tree" aria-label="Unterordner">
    {roots.map(({ node, key }) => <FolderNode key={key} node={node} nodeKey={key} depth={1} ancestors={[]}
      callbacks={callbacks} selectedKey={selectedKey} maxDepth={limit} />)}
  </div>;
}

/** Local, lazy read-only expansion; changing scope discards every cached branch. */
export default function CompactFolderTree(props) {
  return <TreeScope key={String(props.scopeKey ?? "")} {...props} />;
}
