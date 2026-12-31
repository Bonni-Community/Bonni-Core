import { useEffect, useRef, useState } from "react";

/** Supplies a medium only. The caller resolves the identity through Core. */
export default function IdentityCodeInput({ onIdentify, disabled = false }) {
  const [code, setCode] = useState("");
  const [camera, setCamera] = useState(false);
  const [problem, setProblem] = useState("");
  const video = useRef(null), active = useRef(null), timer = useRef(null), sequence = useRef(0);
  function stop() {
    sequence.current++;
    clearTimeout(timer.current);
    active.current?.getTracks().forEach(track => track.stop()); active.current = null;
    if (video.current) video.current.srcObject = null;
    setCamera(false);
  }
  useEffect(() => () => { sequence.current++; clearTimeout(timer.current); active.current?.getTracks().forEach(track => track.stop()); }, []);
  useEffect(() => { if (disabled) stop(); }, [disabled]);
  async function startCamera() {
    setProblem("");
    if (typeof globalThis.BarcodeDetector !== "function" || !navigator.mediaDevices?.getUserMedia) {
      setProblem("Die Kameraerkennung ist hier nicht verfügbar. Bitte einen Scanner verwenden oder den Code eingeben."); return;
    }
    const attempt = ++sequence.current;
    try {
      const detector = new globalThis.BarcodeDetector({ formats: ["qr_code"] });
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      if (sequence.current !== attempt) { stream.getTracks().forEach(track => track.stop()); return; }
      active.current = stream; setCamera(true);
      const scan = async () => {
        if (sequence.current !== attempt) return;
        try {
          if (video.current) {
            if (video.current.srcObject !== stream) { video.current.srcObject = stream; await video.current.play(); }
            if (sequence.current !== attempt || !video.current) return;
            if (video.current.readyState >= 2) {
              const results = await detector.detect(video.current);
              if (sequence.current !== attempt) return;
              if (results[0]?.rawValue) { const result = results[0].rawValue; stop(); setCode(result); await onIdentify(result); return; }
            }
          }
          timer.current = setTimeout(scan, 180);
        } catch {
          if (sequence.current !== attempt) return;
          stop(); setProblem("Der Code konnte nicht gelesen werden. Bitte erneut versuchen.");
        }
      };
      timer.current = setTimeout(scan, 50);
    } catch { if (sequence.current === attempt) { stop(); setProblem("Die Kamera konnte nicht geöffnet werden. Bitte einen Scanner verwenden oder den Code eingeben."); } }
  }
  return <div className="identity-code-input">
    <form onSubmit={async event => { event.preventDefault(); if (!disabled && code.trim()) { stop(); await onIdentify(code.trim()); } }}>
      <label>QR-Code, NFC oder Barcode<input aria-label="Identitätscode" autoComplete="off" spellCheck={false} value={code} onChange={event => setCode(event.target.value)} disabled={disabled} maxLength={200} placeholder="Scanner verwenden oder Code eingeben" /></label>
      <button type="submit" disabled={disabled || !code.trim()}>Identität erkennen</button>
      <button type="button" disabled={disabled || camera} onClick={startCamera}>QR mit Kamera lesen</button>
    </form>
    {camera ? <div><video ref={video} muted playsInline aria-label="QR-Kamera" /><button type="button" onClick={stop}>Kamera schließen</button></div> : null}
    {problem ? <p role="status">{problem}</p> : null}
  </div>;
}
