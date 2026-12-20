import { useId } from "react";

/** Original Bonni artwork: small, colorful classic-desktop pictograms. */
export default function DesktopClassicIcon({ type = "folder", className = "", ...props }) {
  const id = `desktop-icon-${useId().replace(/:/g, "")}`;
  const fill = name => `url(#${id}-${name})`;
  const monitor = (x, y, width = 30, height = 24) => <g>
    <path d={`M${x + width * .4} ${y + height}v4h${width * .2}v-4`} fill="#b5bfce" stroke="#66738a" strokeWidth="1" />
    <path d={`M${x + width * .25} ${y + height + 5}h${width * .5}`} stroke="#d5dce7" strokeWidth="2.5" strokeLinecap="round" />
    <rect x={x} y={y} width={width} height={height} rx="2.5" fill={fill("case")} stroke="#52647c" />
    <rect x={x + 3} y={y + 3} width={width - 6} height={height - 7} rx="1" fill={fill("screen")} />
    <path d={`M${x + 4} ${y + height - 5}h${width - 8}`} stroke="#eef5ff" strokeOpacity=".7" />
  </g>;
  return <svg viewBox="0 0 64 64" className={`desktop-classic-icon ${className}`.trim()}
    aria-hidden="true" focusable="false" {...props}>
    <defs>
      <linearGradient id={`${id}-blue`} x1="0" y1="0" x2=".8" y2="1"><stop stopColor="#b7ecff" /><stop offset=".38" stopColor="#46b9ff" /><stop offset="1" stopColor="#0860c9" /></linearGradient>
      <linearGradient id={`${id}-case`} x1="0" y1="0" x2="1" y2="1"><stop stopColor="#f3f5ff" /><stop offset=".5" stopColor="#b5c3d9" /><stop offset="1" stopColor="#74849b" /></linearGradient>
      <linearGradient id={`${id}-screen`} x1="0" y1="0" x2=".8" y2="1"><stop stopColor="#72d0ff" /><stop offset=".5" stopColor="#237de0" /><stop offset="1" stopColor="#15409a" /></linearGradient>
      <linearGradient id={`${id}-folder`} x1="0" y1="0" x2=".3" y2="1"><stop stopColor="#fff4a8" /><stop offset=".4" stopColor="#ffd75a" /><stop offset="1" stopColor="#dea51e" /></linearGradient>
      <radialGradient id={`${id}-globe`} cx=".3" cy=".25" r=".8"><stop stopColor="#b4f1ff" /><stop offset=".45" stopColor="#20a8ec" /><stop offset="1" stopColor="#0759b6" /></radialGradient>
    </defs>
    {type === "profile" ? <g stroke="#0758b3" strokeWidth="1.2">
      <ellipse cx="32" cy="56" rx="19" ry="3" fill="#000" opacity=".18" stroke="none" />
      <path d="M14 54c0-12 5-21 18-21s18 9 18 21c-6 7-30 7-36 0Z" fill={fill("blue")} />
      <circle cx="32" cy="19" r="12" fill={fill("blue")} />
      <path d="M22 49c0-6 2-10 5-12" fill="none" stroke="#c6f0ff" strokeWidth="2" opacity=".7" />
    </g> : type === "display" ? <>
      {monitor(9, 8, 44, 37)}
      <path d="M13 31c9-7 15-1 22-4 5-3 10-5 14-1v9H13Z" fill="#6bba3b" />
      <path d="M17 16h10l-2 4H15Z" fill="#e6f4ff" opacity=".9" />
      <circle cx="43" cy="17" r="3" fill="#fff2bd" />
    </> : type === "language" ? <>
      <circle cx="27" cy="27" r="22" fill={fill("globe")} stroke="#07539c" />
      <path d="m11 14 9-5 8 3 2 6-7 2-4 7-7-2-2-6m25-8 9 8-2 7-9-2-5 7-6-2 2-7m-1 13 9 1 4 5-5 8-7-3-4-7" fill="#77c845" stroke="#579d36" strokeWidth=".5" />
      <path d="m26 40 31-2 4 18-34 2Z" fill={fill("case")} stroke="#697586" />
      {[0, 1, 2].map(row => <path key={row} d={`M${30 + row} ${44 + row * 4}h25`} stroke="#617084" strokeWidth="2" strokeDasharray="3 1.3" />)}
    </> : type === "connections" ? <>
      <path d="M17 39v12h30V39M32 51v7" fill="none" stroke="#a87805" strokeWidth="5" strokeLinejoin="round" />
      <path d="M17 39v12h30V39M32 51v7" fill="none" stroke="#ffd651" strokeWidth="2.5" strokeLinejoin="round" />
      {monitor(3, 10, 25, 23)}{monitor(36, 10, 25, 23)}
      <rect x="28" y="48" width="8" height="7" rx="1" fill="#ffdc5d" stroke="#b68615" />
    </> : type === "select" ? <>
      <path d="M11 5h29l11 11v40H11Z" fill="#f2f7ff" stroke="#4b93cc" strokeWidth="2" />
      <path d="M40 5v12h11" fill="#c7e7ff" stroke="#4b93cc" />
      {[23, 29, 35, 41].map(y => <path key={y} d={`M17 ${y}h22`} stroke="#8ebce0" strokeWidth="2" />)}
      <path d="m35 30 1 28 7-7 5 10 5-3-6-10 10-2Z" fill="#f5f7fb" stroke="#354351" strokeWidth="1.5" />
      <path d="M35 21v5m-8 1 4 3m15-3-5 3m-15 7h5" stroke="#ef9d22" strokeWidth="2.5" strokeLinecap="round" />
    </> : type === "browse" ? <>
      <path d="M7 12V8h20l6 6h23v40H7Z" fill={fill("folder")} stroke="#b68418" strokeWidth="1.3" />
      <rect x="11" y="18" width="46" height="36" rx="2" fill="#eef4fe" stroke="#76899c" strokeWidth="1.5" />
      <path d="M12 19h44v5H12Z" fill={fill("screen")} />
      <rect x="16" y="29" width="19" height="19" fill="#83c9e6" />
      <path d="m17 43 7-8 5 4 5-3v11H17Z" fill="#74b441" />
      <path d="M39 31h12m-12 6h12m-12 6h12" stroke="#7894ab" strokeWidth="2" />
    </> : type === "path" ? <>
      <path d="M6 48V14a4 4 0 0 1 4-4h18l7 7h20v31Z" fill={fill("folder")} stroke="#b18424" strokeWidth="1.3" />
      <rect x="13" y="33" width="47" height="20" rx="2" fill="#f3f6fa" stroke="#7c8998" strokeWidth="1.5" />
      <path d="M18 40h23m-23 6h17" stroke="#83a0b7" strokeWidth="2" />
      <path d="m48 41 4 5 4-5Z" fill="#485b6d" />
    </> : type === "settings" ? <>
      {monitor(6, 8, 39, 31)}
      <g transform="translate(43 43)" fill={fill("folder")} stroke="#a47513" strokeWidth="1.2"><path d="m-4-17 8 0 1 5 4 2 5-2 4 7-4 3v5l4 3-4 7-5-2-4 2-1 5h-8l-1-5-4-2-5 2-4-7 4-3v-5l-4-3 4-7 5 2 4-2Z" /><circle r="6" fill="#fff0ad" /></g>
    </> : <path d="M6 50V15a4 4 0 0 1 4-4h18l7 7h20a3 3 0 0 1 3 3v29Z" fill={fill("folder")} stroke="#b18424" strokeWidth="1.5" />}
  </svg>;
}
