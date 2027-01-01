import http, { Router } from '@bonni/core-http';

import { requireAuth } from "../../../platform/security/identity/middleware/requireAuth.js";
import { requirePermission } from "../../../platform/security/identity/middleware/requirePermission.js";
import { smbConnectionsRouter } from "./smb/smb.routes.js";
import { nextcloudConnectionsRouter } from "./nextcloud/nextcloud.routes.js";
import { transferConnectionsRouter } from "./transfer/transfer.routes.js";
import { webdavConnectionsRouter } from "./webdav/webdav.routes.js";
import { cloudConnectionsRouter, cloudOAuthCallbackRouter } from "./cloud/cloud.routes.js";
import { usbConnectionsRouter } from "./usb/usb.routes.js";
import { documentArchiveRouter } from "./document-archive/document-archive.routes.js";
import { archiveToolsRouter } from "./archive-tools/archive-tools.routes.js";
import { personalFileReferencesRouter } from "./file-references/file-reference.routes.js";
import {
  createArchiveDirectoryController,
  createLogicalArchiveFolderController,
  approveAccountLinkController,
  getAccountLinksController,
  getArchiveWorkspaceController,
  grantArchiveFolderAccessController,
  downloadArchiveFileController,
  listArchiveFolderGrantsController,
  listArchiveDirectoryController,
  listLogicalArchiveFolderController,
  rejectAccountLinkController,
  requestAccountLinkController,
  renameArchiveFileDisplayNameController,
  revokeArchiveFolderGrantController,
  searchArchiveWorkspaceController,
  uploadArchiveFileController,
} from "./explorer.controller.js";

export const systemExplorerRouter = Router();

systemExplorerRouter.use("/workspace/cloud-oauth", cloudOAuthCallbackRouter);
systemExplorerRouter.use(requireAuth);
systemExplorerRouter.use("/workspace", archiveToolsRouter);
systemExplorerRouter.use("/workspace/document-archive", documentArchiveRouter);
systemExplorerRouter.use("/workspace/file-references", personalFileReferencesRouter);
systemExplorerRouter.use("/workspace/connections", smbConnectionsRouter);
systemExplorerRouter.use("/workspace/nextcloud-connections", nextcloudConnectionsRouter);
systemExplorerRouter.use("/workspace/transfer-connections", transferConnectionsRouter);
systemExplorerRouter.use("/workspace/webdav-connections", webdavConnectionsRouter);
systemExplorerRouter.use("/workspace/cloud-connections", cloudConnectionsRouter);
systemExplorerRouter.use("/workspace/usb-connections", usbConnectionsRouter);

systemExplorerRouter.get("/", requirePermission("SYSTEM_ADMIN"), listArchiveDirectoryController);
systemExplorerRouter.post("/folders", requirePermission("SYSTEM_ADMIN"), createArchiveDirectoryController);

systemExplorerRouter.get("/workspace", getArchiveWorkspaceController);
systemExplorerRouter.get("/workspace/account-links", getAccountLinksController);
systemExplorerRouter.post("/workspace/account-links", requestAccountLinkController);
systemExplorerRouter.post("/workspace/account-links/:requestId/approve", approveAccountLinkController);
systemExplorerRouter.delete("/workspace/account-links/:requestId", rejectAccountLinkController);
systemExplorerRouter.get("/workspace/search", searchArchiveWorkspaceController);
systemExplorerRouter.post("/workspace/folders", createLogicalArchiveFolderController);
systemExplorerRouter.post(
  "/workspace/folders/:folderId/files",
  http.raw({
    type: "application/octet-stream",
    limit: Number(process.env.ARCHIVE_UPLOAD_LIMIT_BYTES || 25 * 1024 * 1024),
  }),
  uploadArchiveFileController,
);
systemExplorerRouter.get("/workspace/folders/:folderId", listLogicalArchiveFolderController);
systemExplorerRouter.patch("/workspace/files/:fileId", renameArchiveFileDisplayNameController);
systemExplorerRouter.get("/workspace/files/:fileId/download", downloadArchiveFileController);
systemExplorerRouter.get("/workspace/folders/:folderId/grants", listArchiveFolderGrantsController);
systemExplorerRouter.post("/workspace/folders/:folderId/grants", grantArchiveFolderAccessController);
systemExplorerRouter.delete(
  "/workspace/folders/:folderId/grants/:grantId",
  revokeArchiveFolderGrantController,
);
