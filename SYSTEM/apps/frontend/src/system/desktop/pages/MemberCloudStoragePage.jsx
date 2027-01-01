import MemberRemoteStoragePage from "./MemberRemoteStoragePage.jsx";
import { createCloudWorkspaceBrowserApi, MAX_CLOUD_UPLOAD_BYTES, cloudBrowserError, cloudEntryPath, cloudRelativePath } from "../api/cloudWorkspaceBrowserApi.js";
const CLOUD_BROWSER = Object.freeze({ id:"cloud", label:"Cloud", defaultTitle:"Cloud-Verbindung", ariaLabel:"Cloud-Dateiverwaltung", className:"member-cloud-storage", connectionAttribute:"data-cloud-connection",
 createApi:createCloudWorkspaceBrowserApi,path:cloudRelativePath,entryPath:cloudEntryPath,error:cloudBrowserError,maxUploadBytes:MAX_CLOUD_UPLOAD_BYTES,
 opaquePaths:true,deleteDirectories:false,permanentDelete:false,deleteSuccess:"Datei wurde beim Cloud-Anbieter gelöscht.",contentChanged:"bonni:cloud-content-changed",
 location:(connectionId,path)=>({cloudConnectionId:connectionId,cloudPath:path}) });
export default function MemberCloudStoragePage(props){return <MemberRemoteStoragePage {...props} provider={CLOUD_BROWSER}/>;}
