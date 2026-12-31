// A view over existing authorized Core archive roots, never an archive folder ID.
export const MY_DOCUMENTS_ID = 'view:my-documents';
export const MY_DOCUMENTS_LOCATION = Object.freeze({ documents: true, computer: false, folder: null, trail: [] });

export function isDocumentRoot(folder) {
  return folder?.kind === 'PERSONAL' || folder?.kind === 'DOCUMENTS';
}

export function documentRoots(workspace) {
  return (workspace?.roots || []).filter(isDocumentRoot);
}

export function myDocumentsEntry(workspace) {
  return documentRoots(workspace).length ? {
    id: MY_DOCUMENTS_ID, name: 'Meine Dokumente', kind: 'MY_DOCUMENTS', protected: true,
    readOnly: true, permissions: { read: true, write: false }, virtualDocuments: true,
  } : null;
}

export function visibleArchiveRoots(workspace) {
  const entry = myDocumentsEntry(workspace);
  return [...(entry ? [entry] : []), ...(workspace?.roots || []).filter((folder) => !isDocumentRoot(folder))];
}

export function combineDocumentListings(workspace, listings) {
  const roots = documentRoots(workspace);
  const writeFolder = roots.find((folder) => folder.kind === 'PERSONAL' && !folder.readOnly
    && (folder.permissions?.write || folder.permissions?.deposit)) || null;
  const entry = myDocumentsEntry(workspace) || { id: MY_DOCUMENTS_ID, name: 'Meine Dokumente', kind: 'MY_DOCUMENTS' };
  const entries = new Map(), files = new Map();
  for (const { root, listing } of listings) {
    for (const folder of listing?.entries || []) {
      if (!entries.has(folder.id)) entries.set(folder.id, { ...folder, sourceFolder: root });
    }
    for (const file of listing?.files || []) {
      if (!files.has(file.id)) files.set(file.id, { ...file, sourceFolder: root,
        sourceLabel: root.kind === 'DOCUMENTS' ? 'Bereitgestellte Dokumente' : 'Eigene Dokumente' });
    }
  }
  return {
    folder: { ...entry, readOnly: !writeFolder, permissions: writeFolder?.permissions || { read: true, write: false },
      writableKind: writeFolder?.kind },
    entries: [...entries.values()], files: [...files.values()], writeFolder,
  };
}
