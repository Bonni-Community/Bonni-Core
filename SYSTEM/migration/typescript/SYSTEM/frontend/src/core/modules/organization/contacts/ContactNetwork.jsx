import { useMemo, useRef, useState } from "react";
import { relationLabel } from "./contactPresentation.js";

export default function ContactNetwork({ contact, api, onOpen, onBack, onError }) {
  const [records, setRecords] = useState({ [contact.id]: contact });
  const [transform, setTransform] = useState({ x: 0, y: 0, zoom: 1 });
  const [loading, setLoading] = useState("");
  const dragging = useRef(null);
  const { nodes, edges } = useMemo(() => {
    const all = new Map([[contact.id, { ...contact, level: 0 }]]), edges = new Map();
    const queue = [contact.id], visited = new Set();
    while (queue.length) {
      const id = queue.shift();
      if (visited.has(id)) continue;
      visited.add(id);
      const record = records[id];
      if (!record) continue;
      for (const edge of record.connections || []) {
        const key = edge.id || [id, edge.target.id].sort().join(":") + edge.kind;
        if (!edges.has(key)) edges.set(key, { from: id, to: edge.target.id, label: relationLabel(edge) });
        if (!all.has(edge.target.id) && all.size < 80) {
          const upward = ["MEMBER_OF_FAMILY", "EMPLOYEE_OF", "CONTACT_FOR", "DIRECTOR_OF"].includes(edge.kind);
          const same = ["PARTNER_OF", "RELATED_TO"].includes(edge.kind);
          const delta = same ? 0 : (upward ? -1 : 1) * (edge.reverse ? -1 : 1);
          all.set(edge.target.id, { ...edge.target, level: all.get(id).level + delta });
          queue.push(edge.target.id);
        }
      }
    }
    const levels = new Map();
    for (const node of all.values()) {
      if (!levels.has(node.level)) levels.set(node.level, []);
      levels.get(node.level).push(node);
    }
    for (const [level, row] of levels) row.forEach((node, index) => {
      node.x = 500 + (index - (row.length - 1) / 2) * 230;
      node.y = 310 + level * 155;
    });
    return { nodes: all, edges: [...edges.values()] };
  }, [contact, records]);

  async function expand(id) {
    if (nodes.size >= 80 || loading) return;
    setLoading(id);
    try { const record = await api.read(id); setRecords(previous => ({ ...previous, [id]: record })); }
    catch (error) { onError(error); }
    finally { setLoading(""); }
  }
  const zoom = factor => setTransform(t => ({ ...t, zoom: Math.min(2.5, Math.max(.25, t.zoom * factor)) }));
  return <section className="bonni-contact-network" aria-label="Kontaktnetzwerk">
    <div className="bc-network-tools"><button onClick={onBack}>‹ Zurück</button><span>Kontaktnetzwerk</span><div>
      <button aria-label="Verkleinern" onClick={() => zoom(.8)}>−</button>
      <button onClick={() => setTransform({ x: 0, y: 0, zoom: 1 })}>Zentrieren</button>
      <button aria-label="Vergrößern" onClick={() => zoom(1.25)}>+</button>
    </div></div>
    <svg viewBox="0 0 1000 650" aria-label={`Verbindungen von ${contact.displayName}`}
      onPointerDown={event => {
        if (event.target.closest("[role=button]")) return;
        dragging.current = { clientX: event.clientX, clientY: event.clientY, ...transform };
        event.currentTarget.setPointerCapture(event.pointerId);
      }} onPointerMove={event => {
        if (!dragging.current) return;
        const scale = 1000 / event.currentTarget.getBoundingClientRect().width;
        setTransform(t => ({ ...t, x: dragging.current.x + (event.clientX - dragging.current.clientX) * scale,
          y: dragging.current.y + (event.clientY - dragging.current.clientY) * scale }));
      }} onPointerUp={() => { dragging.current = null; }} onPointerCancel={() => { dragging.current = null; }}>
      <g transform={`translate(${500 + transform.x} ${325 + transform.y}) scale(${transform.zoom}) translate(-500 -325)`}>
        {edges.map((edge, index) => {
          const from = nodes.get(edge.from), to = nodes.get(edge.to);
          if (!from || !to) return null;
          const sameLevel = from.y === to.y;
          return <g key={index}><path d={sameLevel
            ? `M ${from.x} ${from.y - 36} C ${from.x} ${from.y - 88}, ${to.x} ${to.y - 88}, ${to.x} ${to.y - 36}`
            : `M ${from.x} ${from.y} C ${from.x} ${(from.y + to.y) / 2}, ${to.x} ${(from.y + to.y) / 2}, ${to.x} ${to.y}`} />
            <text className="bc-edge-label" x={(from.x + to.x) / 2} y={sameLevel ? from.y - 81 : (from.y + to.y) / 2 - 7}>{edge.label}</text></g>;
        })}
        {[...nodes.values()].map(node => <g key={node.id} transform={`translate(${node.x - 95} ${node.y - 36})`}>
          <g role="button" tabIndex={0} aria-label={`${node.displayName} öffnen`} onClick={() => onOpen(node.id)} onKeyDown={event => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); onOpen(node.id); } }}>
            <rect width="190" height="72" rx="16" className={node.id === contact.id ? "bc-node-focus" : ""} />
            <text x="95" y="29">{node.displayName.length > 23 ? `${node.displayName.slice(0, 22)}…` : node.displayName}</text>
            <text x="95" y="51" className="bc-node-group">{node.groupName || node.group?.name}</text>
          </g>
          {!records[node.id] && nodes.size < 80 && <g role="button" tabIndex={0} aria-label={`Verbindungen von ${node.displayName} erweitern`}
            onClick={() => expand(node.id)} onKeyDown={event => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); expand(node.id); } }}>
            <circle cx="179" cy="68" r="13" /><text x="179" y="73">{loading === node.id ? "…" : "+"}</text>
          </g>}
        </g>)}
      </g>
    </svg>
    <p className="bc-hint">Verschieben mit Ziehen. Kontakt anklicken zum Öffnen.{nodes.size >= 80 ? " Für weitere Verbindungen einen Kontakt öffnen." : ""}</p>
  </section>;
}
