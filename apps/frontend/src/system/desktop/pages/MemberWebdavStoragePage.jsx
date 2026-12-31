import MemberRemoteStoragePage from "./MemberRemoteStoragePage.jsx";
import { createWebdavWorkspaceBrowserApi, MAX_WEBDAV_UPLOAD_BYTES, webdavBrowserError, webdavEntryPath, webdavRelativePath } from "../api/webdavWorkspaceBrowserApi.js";
import "../views/file-storage/MemberWebdavStoragePage.css";

const WEBDAV_BROWSER = Object.freeze({ id: "webdav", label: "WebDAV", defaultTitle: "WebDAV",
  ariaLabel: "WebDAV-Dateiverwaltung", className: "member-webdav-storage", connectionAttribute: "data-webdav-connection",
  createApi: createWebdavWorkspaceBrowserApi, path: webdavRelativePath, entryPath: webdavEntryPath,
  error: webdavBrowserError, maxUploadBytes: MAX_WEBDAV_UPLOAD_BYTES, deleteDirectories: false, permanentDelete: false,
  deleteNotice: name => `„${name}“ wird auf dem WebDAV-Server gelöscht. Der Bonni-Papierkorb wird dabei nicht verwendet. Ob der Server eine Wiederherstellung anbietet, hängt von seiner Konfiguration ab.`,
  deleteSuccess: "Datei wurde auf dem WebDAV-Server gelöscht.", contentChanged: "bonni:webdav-content-changed",
  location: (connectionId, path) => ({ webdavConnectionId: connectionId, webdavPath: path }) });

export default function MemberWebdavStoragePage(props) {
  return <MemberRemoteStoragePage {...props} provider={WEBDAV_BROWSER} />;
}
