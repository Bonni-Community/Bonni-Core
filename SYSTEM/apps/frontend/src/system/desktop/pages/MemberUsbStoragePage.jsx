import MemberRemoteStoragePage from "./MemberRemoteStoragePage.jsx";
import { createUsbWorkspaceBrowserApi, MAX_USB_UPLOAD_BYTES, usbBrowserError, usbEntryPath, usbRelativePath } from "../api/usbWorkspaceBrowserApi.js";
import "../views/file-storage/MemberUsbStoragePage.css";

const USB_BROWSER = Object.freeze({ id: "usb", label: "USB", defaultTitle: "USB-Verbindung",
  ariaLabel: "USB-Dateiverwaltung", className: "member-usb-storage", connectionAttribute: "data-usb-connection",
  createApi: createUsbWorkspaceBrowserApi, path: usbRelativePath, entryPath: usbEntryPath,
  error: usbBrowserError, maxUploadBytes: MAX_USB_UPLOAD_BYTES, deleteDirectories: false, permanentDelete: true,
  permanentDeleteNotice: name => `„${name}“ wird direkt auf dem freigegebenen USB-Laufwerk am Bonni-Server gelöscht. Ordner müssen leer sein. Der Bonni-Papierkorb wird nicht verwendet.`,
  writeCapabilityDefaults: { upload: false, rename: false, folderDelete: false },
  contentChanged: "bonni:usb-content-changed",
  location: (connectionId, path) => ({ usbConnectionId: connectionId, usbPath: path }) });

export default function MemberUsbStoragePage(props) {
  return <MemberRemoteStoragePage {...props} provider={USB_BROWSER} />;
}
