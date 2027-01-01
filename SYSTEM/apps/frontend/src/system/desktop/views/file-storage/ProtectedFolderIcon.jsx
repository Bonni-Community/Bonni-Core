export default function ProtectedFolderIcon({ locked = false }) {
  return <svg className={`member-protected-folder-icon${locked ? ' is-protected' : ''}`} viewBox="0 0 48 48"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 13V9a3 3 0 0 1 3-3h12l5 6h15a3 3 0 0 1 3 3v23a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V13Z" />
    <path d="M5 14h38" />
    {locked && <g className="member-protected-folder-icon__lock">
      <rect x="30" y="31" width="16" height="15" rx="2" fill="var(--member-folder-lock-fill, #dca549)" stroke="#dca549" />
      <path d="M33 31v-4a5 5 0 0 1 10 0v4" stroke="#dca549" strokeWidth="2.5" />
      <path d="M38 37v4" stroke="#17130c" strokeWidth="2" />
    </g>}
  </svg>;
}
