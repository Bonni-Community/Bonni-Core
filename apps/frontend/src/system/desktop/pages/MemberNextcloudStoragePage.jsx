import MemberRemoteStoragePage from "./MemberRemoteStoragePage.jsx";
import { createNextcloudWorkspaceBrowserApi, MAX_NEXTCLOUD_UPLOAD_BYTES, nextcloudBrowserError, nextcloudEntryPath, nextcloudRelativePath } from "../api/nextcloudWorkspaceBrowserApi.js";
import "../views/file-storage/MemberNextcloudStoragePage.css";

const NEXTCLOUD_BROWSER = Object.freeze({ id: "nextcloud", label: "Nextcloud", defaultTitle: "Nextcloud",
  ariaLabel: "Nextcloud-Dateiverwaltung", className: "member-nextcloud-storage", connectionAttribute: "data-nextcloud-connection",
  createApi: createNextcloudWorkspaceBrowserApi, path: nextcloudRelativePath, entryPath: nextcloudEntryPath,
  error: nextcloudBrowserError, maxUploadBytes: MAX_NEXTCLOUD_UPLOAD_BYTES, deleteDirectories: false, permanentDelete: false,
  contentChanged: "bonni:nextcloud-content-changed",
  location: (connectionId, path) => ({ nextcloudConnectionId: connectionId, nextcloudPath: path }) });

export default function MemberNextcloudStoragePage(props) {
  return <MemberRemoteStoragePage {...props} provider={NEXTCLOUD_BROWSER} />;
}
