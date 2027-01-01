import { apiRequest } from "../../api/apiClient.js";
import {
  fetchArchiveWorkspace,
  fetchArchiveWorkspaceFolder,
} from "../../api/controlCenterExplorerApi.js";

const BASE = "/api/system/explorer/workspace";

// Every app uses the authenticated Core workspace, with the server deciding access.
export const fetchPersonalArchive = fetchArchiveWorkspace;
export const fetchPersonalArchiveFolder = fetchArchiveWorkspaceFolder;

export function createPersonalArchiveFolder(token, { parentId, name }) {
  return apiRequest(`${BASE}/folders`, {
    token, method: "POST", allowFailover: false, body: { parentId, name },
  });
}

export function searchPersonalArchive(token, query) {
  return apiRequest(`${BASE}/search?q=${encodeURIComponent(String(query || ""))}`, { token });
}

export function uploadPersonalArchiveFile(token, { folderId, file, displayName }) {
  return apiRequest(`${BASE}/folders/${encodeURIComponent(folderId)}/files`, {
    token, method: "POST", allowFailover: false,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Archive-Original-Name": encodeURIComponent(file?.name || "Datei"),
      "X-Archive-Display-Name": encodeURIComponent(displayName || file?.name || "Datei"),
      "X-Archive-Content-Type": encodeURIComponent(file?.type || "application/octet-stream"),
    },
    body: file,
  });
}

export function renamePersonalArchiveFile(token, fileId, displayName) {
  return apiRequest(`${BASE}/files/${encodeURIComponent(fileId)}`, {
    token, method: "PATCH", allowFailover: false, body: { displayName },
  });
}

export function downloadPersonalArchiveFile(token, fileId) {
  return apiRequest(`${BASE}/files/${encodeURIComponent(fileId)}/download`, {
    token, responseType: "blob", allowFailover: false, cache: "no-store",
  });
}
