import MemberRemoteStoragePage from "./MemberRemoteStoragePage.jsx";
import { createTransferWorkspaceBrowserApi, MAX_TRANSFER_UPLOAD_BYTES, transferBrowserError, transferEntryPath, transferRelativePath } from "../api/transferWorkspaceBrowserApi.js";
import "../views/file-storage/MemberTransferStoragePage.css";

const TRANSFER_BROWSER = Object.freeze({ id: "transfer", label: "FTP/SFTP", defaultTitle: "FTP-/SFTP-Verbindung",
  ariaLabel: "FTP-/SFTP-Dateiverwaltung", className: "member-transfer-storage", connectionAttribute: "data-transfer-connection",
  createApi: createTransferWorkspaceBrowserApi, path: transferRelativePath, entryPath: transferEntryPath,
  error: transferBrowserError, maxUploadBytes: MAX_TRANSFER_UPLOAD_BYTES, deleteDirectories: false, permanentDelete: true,
  writeCapabilityDefaults: { upload: false, rename: false, folderDelete: false },
  contentChanged: "bonni:transfer-content-changed",
  location: (connectionId, path) => ({ transferConnectionId: connectionId, transferPath: path }) });

export default function MemberTransferStoragePage(props) {
  return <MemberRemoteStoragePage {...props} provider={TRANSFER_BROWSER} />;
}
