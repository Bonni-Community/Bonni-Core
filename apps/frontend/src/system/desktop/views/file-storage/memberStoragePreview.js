/**
 * Explicit, ephemeral sample storage for the DEV36 interface preview.
 * No authentication, persistence, network calls or production archive access.
 * Every factory call creates an independent set of synthetic drives and files.
 */
export function createMemberStoragePreview({ readOnlyDriveIds = [], capabilitiesByDrive = {} } = {}) {
  const previewMembers = [
    { id: "owner", email: "owner@example.org", name: "Eigentümer", displayName: "Eigentümer" },
    { id: "member", email: "mitglied@example.org", name: "Mitglied", displayName: "Mitglied" },
  ];
  let viewerEmail = previewMembers[0].email;
  let nextDriveId = 0;
  let nextInvitationId = 0;
  const invitations = new Map();
  const memberships = new Map();
  const definitions = [
    { id: "local", name: "Festplatte", provider: "network", storageKind: "bonni", ownerEmail: "owner@example.org" },
    { id: "onedrive", name: "OneDrive", provider: "onedrive", storageKind: "cloud", ownerEmail: "owner@example.org" },
    { id: "nextcloud", name: "Nextcloud", provider: "nextcloud", storageKind: "cloud", ownerEmail: "owner@example.org" },
    { id: "member-local", name: "Festplatte", provider: "network", storageKind: "bonni", ownerEmail: "mitglied@example.org" },
  ];
  const drives = new Map(definitions.map((definition) => {
    const overrides = capabilitiesByDrive[definition.id] || {};
    const capabilities = {
      read: overrides.read !== false,
      write: !readOnlyDriveIds.includes(definition.id) && overrides.write !== false,
      delete: !readOnlyDriveIds.includes(definition.id) && overrides.delete !== false,
    };
    if (!capabilities.write) capabilities.delete = false;
    return [definition.id, { ...definition, rootId: null, readOnly: !capabilities.write, capabilities }];
  }));
  let nextId = 0;
  let entries = new Map();
  // File contents exist only here. Cloud seeds represent files already imported
  // into Bonni once. A cloud destination still requires a real provider export;
  // this isolated preview only reports that operation, without making any call.
  const objects = new Map();
  const keyOf = (driveId, id) => `${driveId}\u0000${id}`;
  const visible = (entry) => {
    if (entry.type !== "file") return { ...entry };
    const object = objects.get(entry.objectId);
    if (!object) fail("OBJECT_NOT_FOUND", "Der zentrale Dateiinhalt ist nicht verfügbar.");
    return { ...entry, mimeType: object.mimeType, sizeBytes: object.sizeBytes };
  };
  const copyDrive = (drive) => ({ ...drive, capabilities: { ...drive.capabilities } });
  const foldedName = (name) => String(name).normalize("NFC").toLocaleLowerCase("de-DE");

  function fail(code, message) {
    const error = new Error(message);
    error.code = code;
    throw error;
  }

  function accessibleDrive(drive) {
    if (!drive) return null;
    if (drive.ownerEmail === viewerEmail) return drive;
    const permission = memberships.get(drive.id)?.get(viewerEmail);
    if (!permission) return null;
    const writable = permission === "write" && drive.capabilities.write;
    return { ...drive, readOnly: !writable, shared: true,
      capabilities: { read: drive.capabilities.read, write: writable, delete: writable && drive.capabilities.delete } };
  }

  function driveFor(driveId, capability) {
    const raw = drives.get(driveId);
    if (!raw) fail("DRIVE_NOT_FOUND", "Dieses Laufwerk ist nicht verfügbar.");
    const drive = accessibleDrive(raw);
    if (!drive) fail("ACCESS_DENIED", "Dieses Laufwerk ist für dieses Benutzerkonto nicht freigegeben.");
    if (capability && !drive.capabilities[capability]) {
      fail("ACCESS_DENIED", capability === "read"
        ? `„${drive.name}“ darf nicht gelesen werden.`
        : `„${drive.name}“ ist für diese Änderung gesperrt.`);
    }
    return drive;
  }

  function entryFor(driveId, id) {
    const entry = entries.get(keyOf(driveId, id));
    if (!entry) fail("ENTRY_NOT_FOUND", "Die ausgewählte Datei oder der Ordner ist nicht mehr vorhanden.");
    return entry;
  }

  function folderFor(driveId, folderId) {
    if (folderId == null) return null;
    const folder = entryFor(driveId, folderId);
    if (folder.type !== "folder") fail("INVALID_TARGET", "Als Ziel muss ein Ordner ausgewählt sein.");
    return folder;
  }

  function addSeed(driveId, id, parentId, name, type, content = "", mimeType = "text/plain") {
    const objectId = type === "file" ? `object-${id}` : undefined;
    if (objectId) {
      objects.set(objectId, { content, mimeType, sizeBytes: new TextEncoder().encode(content).byteLength,
        storageKey: `preview-central-objects/${objectId}` });
    }
    entries.set(keyOf(driveId, id), {
      driveId, id, parentId, name, type,
      ...(objectId ? { objectId } : {}),
    });
  }

  addSeed("local", "local-inbox", null, "Eingang", "folder");
  addSeed("local", "local-rules", null, "Stüberl-Regeln.txt", "file", "Vorschau: Dies sind ausschließlich synthetische Beispieldaten.\n");
  addSeed("onedrive", "onedrive-menu", null, "Speiseplan.txt", "file", "Stüberl – Beispiel-Speiseplan\nMontag: Gemüsepfanne\nDienstag: Pasta\n");
  addSeed("onedrive", "onedrive-drinks", null, "Getränkeliste.csv", "file", "Produkt;Kategorie\nCola;Alkoholfrei\nWasser;Alkoholfrei\n", "text/csv");
  addSeed("onedrive", "onedrive-documents", null, "Vereinsunterlagen", "folder");
  addSeed("onedrive", "onedrive-minutes", "onedrive-documents", "Beispielprotokoll.txt", "file", "Vorschau-Protokoll\nKeine realen Vereinsdaten.\n");
  addSeed("onedrive", "onedrive-nested", "onedrive-documents", "Vorlagen", "folder");
  addSeed("onedrive", "onedrive-template", "onedrive-nested", "Notizvorlage.txt", "file", "Vorschau – Notizvorlage\nDatum:\nNotizen:\n");
  addSeed("nextcloud", "nextcloud-archive", null, "Archiv", "folder");
  addSeed("nextcloud", "nextcloud-shifts", null, "Schichtplan.txt", "file", "Vorschau-Schichtplan\nNoch keine Schichten eingetragen.\n");

  function normalizeReferences(references) {
    if (!Array.isArray(references) || !references.length) fail("EMPTY_SELECTION", "Bitte zuerst Dateien oder Ordner auswählen.");
    const unique = new Map();
    for (const reference of references) {
      if (!reference || typeof reference.driveId !== "string" || typeof reference.id !== "string") {
        fail("INVALID_SELECTION", "Die Dateiauswahl ist ungültig.");
      }
      driveFor(reference.driveId, "read");
      const entry = entryFor(reference.driveId, reference.id);
      unique.set(keyOf(entry.driveId, entry.id), entry);
    }
    return [...unique.values()];
  }

  function isWithin(driveId, folderId, ancestorId) {
    const seen = new Set();
    let currentId = folderId;
    while (currentId != null) {
      if (currentId === ancestorId) return true;
      if (seen.has(currentId)) fail("INVALID_TREE", "Die Ordnerstruktur ist ungültig.");
      seen.add(currentId);
      currentId = entryFor(driveId, currentId).parentId;
    }
    return false;
  }

  function selectedRoots(selected) {
    return selected.filter((entry) => !selected.some((other) => (
      other !== entry && other.driveId === entry.driveId && other.type === "folder"
      && isWithin(entry.driveId, entry.parentId, other.id)
    )));
  }

  function subtree(root) {
    const result = [];
    const seen = new Set();
    function visit(entry) {
      const key = keyOf(entry.driveId, entry.id);
      if (seen.has(key)) fail("INVALID_TREE", "Die Ordnerstruktur ist ungültig.");
      seen.add(key);
      result.push(entry);
      if (entry.type === "folder") {
        for (const child of entries.values()) {
          if (child.driveId === entry.driveId && child.parentId === entry.id) visit(child);
        }
      }
    }
    visit(root);
    return result;
  }

  return {
    // Test-only diagnostics for this synthetic adapter. These are deliberately
    // absent from production storage APIs and must not be rendered as user data.
    getDiagnostics() {
      return { objectCount: objects.size, totalBytes: [...objects.values()].reduce((total, object) => total + object.sizeBytes, 0),
        objects: [...objects.entries()].map(([objectId, object]) => ({ objectId,
          storageKey: object.storageKey, mimeType: object.mimeType, sizeBytes: object.sizeBytes,
          bytes: [...new TextEncoder().encode(object.content)] })) };
    },

    getViewer() {
      return viewerEmail;
    },

    getPreviewMembers() {
      return previewMembers.map((member) => ({ ...member }));
    },

    setViewer(email) {
      const normalized = String(email ?? "").trim().toLowerCase();
      if (!previewMembers.some((member) => member.email === normalized)) {
        fail("UNKNOWN_MEMBER", "Dieses Vorschau-Benutzerkonto ist nicht verfügbar.");
      }
      viewerEmail = normalized;
      return viewerEmail;
    },

    async createNetworkDrive({ name, inviteEmail, permission } = {}) {
      const driveName = String(name ?? "").trim();
      const recipientEmail = String(inviteEmail ?? "").trim().toLowerCase();
      if (!driveName || driveName.length > 80 || /[\u0000-\u001f]/u.test(driveName)) {
        fail("INVALID_NAME", "Bitte einen Laufwerksnamen mit höchstens 80 Zeichen eingeben.");
      }
      if (permission !== "read" && permission !== "write") fail("INVALID_PERMISSION", "Bitte Lesen oder Lesen und Schreiben auswählen.");
      if (!previewMembers.some((member) => member.email === recipientEmail)) {
        fail("UNKNOWN_MEMBER", "In der Vorschau kann nur eines der beiden Beispielkonten eingeladen werden.");
      }
      if (recipientEmail === viewerEmail) fail("INVALID_RECIPIENT", "Bitte ein anderes Mitglied einladen.");
      if ([...drives.values()].some((drive) => drive.ownerEmail === viewerEmail && foldedName(drive.name) === foldedName(driveName))) {
        fail("NAME_CONFLICT", "Für dieses Benutzerkonto gibt es bereits ein Laufwerk mit diesem Namen.");
      }
      const drive = { id: `network-${++nextDriveId}`, name: driveName, provider: "network", storageKind: "bonni", ownerEmail: viewerEmail,
        rootId: null, readOnly: false, capabilities: { read: true, write: true, delete: true } };
      const invitation = { id: `invitation-${++nextInvitationId}`, driveId: drive.id, driveName: drive.name,
        ownerEmail: viewerEmail, recipientEmail, permission, status: "pending" };
      // Sharing adds membership to this exact drive. No entries or file contents
      // are copied when the invitation is created or accepted.
      drives.set(drive.id, drive);
      invitations.set(invitation.id, invitation);
      return { drive: copyDrive(drive), invitation: { ...invitation } };
    },

    async listInvitations() {
      return [...invitations.values()].filter((invitation) => invitation.recipientEmail === viewerEmail)
        .map((invitation) => ({ ...invitation }));
    },

    async respondToInvitation(id, response) {
      const invitation = invitations.get(id);
      if (!invitation || invitation.recipientEmail !== viewerEmail) fail("ACCESS_DENIED", "Diese Einladung gehört nicht zu diesem Benutzerkonto.");
      if (response !== "accept" && response !== "decline") fail("INVALID_RESPONSE", "Bitte Annehmen oder Ablehnen auswählen.");
      if (invitation.status !== "pending") fail("INVITATION_CLOSED", "Diese Einladung wurde bereits beantwortet.");
      const next = { ...invitation, status: response === "accept" ? "accepted" : "declined" };
      if (response === "accept") {
        const members = memberships.get(invitation.driveId) || new Map();
        members.set(viewerEmail, invitation.permission);
        memberships.set(invitation.driveId, members);
      }
      invitations.set(id, next);
      return { ...next };
    },

    async listDrives() {
      return [...drives.values()].map(accessibleDrive).filter((drive) => drive?.capabilities.read).map(copyDrive);
    },

    async listEntries(driveId, parentId = null) {
      driveFor(driveId, "read");
      folderFor(driveId, parentId);
      return [...entries.values()]
        .filter((entry) => entry.driveId === driveId && entry.parentId === (parentId ?? null))
        .sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name, "de") : a.type === "folder" ? -1 : 1)
        .map(visible);
    },

    async search(query) {
      const term = foldedName(String(query ?? "").trim());
      if (!term) return [];
      return [...entries.values()]
        .filter((entry) => accessibleDrive(drives.get(entry.driveId))?.capabilities.read && foldedName(entry.name).includes(term))
        .map(visible);
    },

    async openFile(driveId, id) {
      driveFor(driveId, "read");
      const entry = entryFor(driveId, id);
      if (entry.type !== "file") fail("NOT_A_FILE", "Bitte eine Datei zum Öffnen auswählen.");
      const object = objects.get(entry.objectId);
      if (!object) fail("OBJECT_NOT_FOUND", "Der zentrale Dateiinhalt ist nicht verfügbar.");
      return { entry: visible(entry), name: entry.name, mimeType: object.mimeType, text: object.content };
    },

    async transfer({ entries: references, targetDriveId, targetFolderId = null, mode } = {}) {
      if (mode !== "copy" && mode !== "cut") fail("INVALID_OPERATION", "Bitte Kopieren oder Ausschneiden auswählen.");
      const targetDrive = driveFor(targetDriveId, "write");
      folderFor(targetDriveId, targetFolderId);
      const selected = normalizeReferences(references);
      if (mode === "cut") {
        for (const entry of selected) driveFor(entry.driveId, "delete");
      }
      const roots = selectedRoots(selected);
      const existingNames = new Set([...entries.values()]
        .filter((entry) => entry.driveId === targetDriveId && entry.parentId === (targetFolderId ?? null))
        .map((entry) => foldedName(entry.name)));
      const trees = roots.map((root) => {
        if (root.driveId === targetDriveId && root.type === "folder" && isWithin(targetDriveId, targetFolderId, root.id)) {
          fail("INVALID_TARGET", "Ein Ordner kann nicht in sich selbst oder einen seiner Unterordner übertragen werden.");
        }
        const name = foldedName(root.name);
        if (existingNames.has(name)) fail("NAME_CONFLICT", `Im Ziel gibt es bereits „${root.name}“. Es wurde nichts überschrieben.`);
        existingNames.add(name);
        return subtree(root);
      });

      // Build destination directory metadata in isolation. objectId references
      // remain identical: explicit Copy never duplicates central object bytes.
      // Cut commits destination/source directory changes atomically as well.
      const staged = new Map(entries);
      let stagedNextId = nextId;
      const copiedRoots = [];
      const copiedFiles = [];
      for (const tree of trees) {
        const remapped = new Map();
        for (let index = 0; index < tree.length; index++) {
          const source = tree[index];
          const id = `preview-entry-${++stagedNextId}`;
          const copy = { ...source, id, driveId: targetDriveId,
            parentId: index === 0 ? (targetFolderId ?? null) : remapped.get(source.parentId) };
          if (index > 0 && !copy.parentId) fail("INVALID_TREE", "Der Zielordner konnte nicht aufgebaut werden.");
          remapped.set(source.id, id);
          staged.set(keyOf(targetDriveId, id), copy);
          if (index === 0) copiedRoots.push(visible(copy));
          if (copy.type === "file") copiedFiles.push(copy);
        }
      }
      if (mode === "cut") {
        for (const tree of trees) for (const source of tree) staged.delete(keyOf(source.driveId, source.id));
      }
      entries = staged;
      nextId = stagedNextId;
      const cloudTransfers = targetDrive.storageKind === "cloud" ? copiedFiles.map((entry) => ({
        direction: "export", provider: targetDrive.provider, targetDriveId, objectId: entry.objectId,
      })) : [];
      // These records describe future provider work only. Remote deletion would
      // run only after successful target export; the preview performs neither.
      const remoteDeletes = mode === "cut" ? roots.filter((entry) => drives.get(entry.driveId)?.storageKind === "cloud")
        .map((entry) => ({ provider: drives.get(entry.driveId).provider, sourceDriveId: entry.driveId,
          entryId: entry.id, ...(entry.objectId ? { objectId: entry.objectId } : {}) })) : [];
      return { mode, entries: copiedRoots, count: copiedRoots.length, cloudTransfers, remoteDeletes };
    },

    async deleteEntries(references) {
      const selected = normalizeReferences(references);
      for (const entry of selected) driveFor(entry.driveId, "delete");
      const roots = selectedRoots(selected);
      const removed = roots.flatMap(subtree);
      const staged = new Map(entries);
      for (const entry of removed) staged.delete(keyOf(entry.driveId, entry.id));
      entries = staged;
      return { deleted: removed.map(visible), count: roots.length };
    },
  };
}
