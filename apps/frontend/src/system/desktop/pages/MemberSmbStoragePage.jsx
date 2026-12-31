import MemberRemoteStoragePage from "./MemberRemoteStoragePage.jsx";
import { createSmbWorkspaceBrowserApi, MAX_SMB_UPLOAD_BYTES, smbBrowserError, smbEntryPath, smbRelativePath } from "../api/smbWorkspaceBrowserApi.js";

const SMB_BROWSER = Object.freeze({ id: "smb", label: "SMB", ariaLabel: "SMB-Dateiverwaltung", className: "member-smb-storage",
  connectionAttribute: "data-smb-connection", createApi: createSmbWorkspaceBrowserApi, path: smbRelativePath,
  entryPath: smbEntryPath, error: smbBrowserError, maxUploadBytes: MAX_SMB_UPLOAD_BYTES,
  deleteDirectories: true, permanentDelete: true, contentChanged: "bonni:smb-content-changed",
  location: (connectionId, path) => ({ smbConnectionId: connectionId, smbPath: path }) });

export default function MemberSmbStoragePage(props) {
  return <MemberRemoteStoragePage {...props} provider={SMB_BROWSER} />;
}
