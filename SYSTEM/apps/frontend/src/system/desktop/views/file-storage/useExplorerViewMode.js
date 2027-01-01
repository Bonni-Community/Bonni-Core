import { useEffect, useState } from "react";

const MODES = ["details", "list", "tiles"];
export const normalizeExplorerViewMode = value => MODES.includes(value) ? value : "tiles";

export function useExplorerViewMode(preferences, onPreferencesChange) {
  const [mode, setMode] = useState(() => normalizeExplorerViewMode(preferences?.viewMode));
  useEffect(() => { setMode(normalizeExplorerViewMode(preferences?.viewMode)); }, [preferences?.viewMode]);
  function change(next) {
    const value = normalizeExplorerViewMode(next);
    setMode(value);
    onPreferencesChange?.({ ...preferences, viewMode: value });
  }
  return [mode, change];
}

export const explorerViewMenuItems = (mode, change) => [
  { id: "tiles", label: "Kacheln" },
  { id: "list", label: "Liste" },
  { id: "details", label: "Details" },
].map(item => ({ ...item, id: `view-${item.id}`, radioGroup: "explorer-view-mode", checked: mode === item.id, onSelect: () => change(item.id) }));

export function explorerFileType(name) {
  const match = /\.([a-z0-9]{1,12})$/i.exec(String(name || ""));
  return match ? `${match[1].toUpperCase()}-Datei` : "Datei";
}

export function explorerSize(value, locale = "de-DE") {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
  const unit = value < 1024 ? "B" : value < 1048576 ? "KB" : "MB";
  const divisor = unit === "B" ? 1 : unit === "KB" ? 1024 : 1048576;
  return `${(value / divisor).toLocaleString(locale === "en-GB" ? "en-GB" : "de-DE", { maximumFractionDigits: unit === "B" ? 0 : 1 })} ${unit}`;
}

export function explorerModified(value, locale = "de-DE") {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString(locale === "en-GB" ? "en-GB" : "de-DE", { dateStyle: "short", timeStyle: "short" });
}
