import MemberRemoteStoragePage from "./MemberRemoteStoragePage.jsx";
import { createLocalFolderApi, MAX_LOCAL_FILE_BYTES, localFolderError, localEntryPath, localRelativePath } from "../api/localFolderApi.js";

const LOCAL_BROWSER = Object.freeze({ id: "local", label: "Geräteordner", defaultTitle: "Geräteordner",
  ariaLabel: "Geräteordner-Dateiverwaltung", className: "member-local-storage", connectionAttribute: "data-local-connection",
  createApi: (token, { ownerKey }) => createLocalFolderApi({ ownerKey, sessionKey: token }), path: localRelativePath, entryPath: localEntryPath,
  error: localFolderError, maxUploadBytes: MAX_LOCAL_FILE_BYTES, deleteDirectories: true, permanentDelete: true,
  permanentDeleteNotice: name => `„${name}“ wird direkt aus diesem Geräte- oder Browserordner gelöscht. Ordner müssen leer sein. Der Bonni-Papierkorb wird nicht verwendet.`,
  writeCapabilityDefaults: { upload: false, rename: false, folderDelete: false }, contentChanged: "bonni:local-content-changed",
  location: (connectionId, path) => ({ localConnectionId: connectionId, localPath: path }) });
export default function MemberLocalFolderStoragePage(props) { return <MemberRemoteStoragePage {...props} provider={LOCAL_BROWSER} />; }
