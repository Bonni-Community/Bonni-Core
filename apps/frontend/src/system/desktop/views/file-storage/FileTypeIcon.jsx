import { getFileTypeInfo } from "./fileTypeIcons.js";
import "./FileTypeIcon.css";

/** Original small vectors: Windows-style file metaphors without app logos/fonts. */
export default function FileTypeIcon({ name, originalName, mimeType, className = "" }) {
  const type = getFileTypeInfo({ name, originalName, mimeType });
  const icon = type.id;
  return <svg className={`member-file-type-icon ${className}`.trim()} viewBox="0 0 32 36" fill="none"
    aria-hidden="true" focusable="false" data-file-type={icon} data-file-extension={type.extension}>
    <path d="M8 1.5h12L28.5 10v22A2.5 2.5 0 0 1 26 34.5H8A2.5 2.5 0 0 1 5.5 32V4A2.5 2.5 0 0 1 8 1.5Z" fill="#f2f5f8" stroke="#a8b6c8" />
    <path d="M20 2v7a1 1 0 0 0 1 1h7" fill="#d5e0ec" stroke="#a8b6c8" />
    <path d="M10 10h6M10 14h13M10 18h13M10 22h10" stroke="#c2cdda" strokeWidth="1.3" strokeLinecap="round" />
    {icon === "file" ? <path d="M10 26h13M10 30h8" stroke="#a7b3c2" strokeWidth="1.3" strokeLinecap="round" /> : <>
      <rect x="1" y="17" width="28" height="17" rx="2.5" fill={type.color} />
      {["pdf", "archive", "document", "text", "font"].includes(icon) && <text x="15" y="28.6" textAnchor="middle" fill="white" fontSize={type.badge.length > 3 ? 8 : 9} fontWeight="700" fontFamily="Arial, sans-serif" letterSpacing=".2">{type.badge}</text>}
      {icon === "archive" && <g fill="#d8c6a9"><path d="M22 3.8h2.5v2H22zm-2 2h2.5v2H20zm2 2h2.5v2H22zm-2 2h2.5v2H20zm2 2h2.5v2H22z" /><rect x="20.5" y="13.1" width="4" height="3" rx=".6" stroke="#93784f" strokeWidth=".6" /></g>}
      {icon === "audio" && <g stroke="white" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M12.5 28V21l8-1.6v7" /><path d="m12.5 23 8-1.6" /><ellipse cx="10.4" cy="28.2" rx="2.1" ry="1.6" fill="white" /><ellipse cx="18.4" cy="26.8" rx="2.1" ry="1.6" fill="white" /></g>}
      {icon === "video" && <g stroke="white" strokeWidth="1.1"><rect x="6" y="20.2" width="18" height="10.6" rx="1" /><path d="M9 20.5v10M21 20.5v10M6.5 23.8H9m-2.5 3.4H9m12-3.4h2.5M21 27.2h2.5" /><path d="m13 23 5 2.5-5 2.5Z" fill="white" stroke="none" /></g>}
      {icon === "image" && <g stroke="white" strokeWidth="1.2" strokeLinejoin="round"><rect x="6" y="20.5" width="18" height="10.5" rx="1" /><circle cx="19.8" cy="23.5" r="1.4" fill="white" stroke="none" /><path d="m7 29 5.2-5 4.1 3.7 2-1.8 4.7 4" /></g>}
      {icon === "spreadsheet" && <g stroke="white" strokeWidth="1.1"><rect x="6.4" y="20.5" width="17.2" height="10.8" rx=".6" /><path d="M6.5 24h17M6.5 27.7h17M12 20.5v10.8m5.7-10.8v10.8" /></g>}
      {icon === "presentation" && <g stroke="white" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"><rect x="6.5" y="20.2" width="17" height="9.6" rx=".7" /><path d="M15 30v2m-3 0h6M10 26.8l3.2-3.4 3.3 2 3.3-3.1" /></g>}
      {icon === "code" && <g stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m10.5 21.7-4.1 4 4.1 4m9-8 4.1 4-4.1 4m-3-9-3 10" /></g>}
      {icon === "executable" && <g stroke="white" strokeWidth="1.5" strokeLinecap="round"><circle cx="15" cy="25.6" r="4.7" /><circle cx="15" cy="25.6" r="1.5" /><path d="M15 19v2m0 9.2v2m6.6-6.6h-2M10.4 25.6h-2m11.2-4.6-1.5 1.5m-6.5 6.5-1.5 1.5m9.5 0L18 29m-6.5-6.5L10 21" /></g>}
      {icon === "disk" && <g stroke="white" strokeWidth="1.2"><circle cx="15" cy="25.7" r="6.2" /><circle cx="15" cy="25.7" r="1.6" /><path d="m18 21-1 2m-5 5.4-1.2 1.6" /></g>}
      {icon === "database" && <g stroke="white" strokeWidth="1.2"><ellipse cx="15" cy="21.7" rx="6.4" ry="2.1" /><path d="M8.6 21.8v8c0 2.7 12.8 2.7 12.8 0v-8M8.6 25.8c0 2.7 12.8 2.7 12.8 0" /></g>}
      {icon === "email" && <g stroke="white" strokeWidth="1.2" strokeLinejoin="round"><rect x="6" y="20.5" width="18" height="10.8" rx="1" /><path d="m6.5 21 8.5 6 8.5-6M6.5 30.5l5.2-5m6.6 0 5.2 5" /></g>}
    </>}
  </svg>;
}
