export default function FolderTreeTrashButton({ onOpenTrash }) {
  if (typeof onOpenTrash !== "function") return null;
  return <div className="member-file-storage-tree-row">
    <span aria-hidden="true" style={{ width: 22, flexShrink: 0 }} />
    <button type="button" aria-label="Papierkorb anzeigen" onClick={onOpenTrash}>
      <svg viewBox="0 0 48 48" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2.5"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path d="M10 13h28M19 8h10l2 5M14 14l2 27h16l2-27M21 19v15m6-15v15" />
      </svg>
      <span>Papierkorb</span>
    </button>
  </div>;
}
