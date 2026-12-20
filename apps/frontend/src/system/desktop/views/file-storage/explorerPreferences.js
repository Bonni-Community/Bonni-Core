/** Display preferences never change a provider path or an archive identifier. */
export function explorerPathSeparator(preferences) {
  return preferences?.pathSeparator === "\\" ? "\\" : "/";
}

/** A modifier click selects; a keyboard/screen-reader button activation opens. */
export function activatesExplorerEntry(event, openMode = "double", kind = "click") {
  if (event?.ctrlKey || event?.metaKey || event?.shiftKey || event?.altKey) return false;
  if (kind === "double") return openMode !== "single";
  if (event?.detail === 0) return true;
  return openMode === "single" && (event?.detail ?? 1) === 1;
}

export function openExplorerFolder(location, preferences, onOpenNewWindow, navigate) {
  if (preferences?.folderMode === "new" && typeof onOpenNewWindow === "function") {
    return onOpenNewWindow(location);
  }
  return navigate(location);
}
