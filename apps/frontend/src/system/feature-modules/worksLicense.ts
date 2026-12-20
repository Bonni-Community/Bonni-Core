import {apiRequest} from "../api/apiClient.js";

type Comparison="matched"|"mismatch"|"missing"|"unavailable";
type CaptureScan={
  field5Digest:(number:string)=>Promise<string>;
  openLicenseTilt:(options:{signal:AbortSignal;compareField5:(digest:string,signal:AbortSignal)=>Promise<Comparison>})=>Promise<unknown>;
};
const entry="/capture-addon/dev41/capture-scan.js";
export async function scanner():Promise<CaptureScan>{
  const module:CaptureScan=await import(/* @vite-ignore */ entry);
  if(typeof module.openLicenseTilt!=="function"||typeof module.field5Digest!=="function")throw Error("CAPTURE_UNAVAILABLE");
  return module;
}
export async function openWorksLicense(token:string,signal:AbortSignal,current:()=>boolean,ready:()=>void){
  const capture=await scanner();
  if(signal.aborted||!current())return;
  const dialog=capture.openLicenseTilt({signal,async compareField5(digest,attempt){
    if(!current()||attempt.aborted)return "unavailable";
    const reply=await apiRequest("/api/system/user/me/driving-license/compare",{
      token,method:"POST",body:{digest},sensitive:true,allowFailover:false,cache:"no-store",
      signal:AbortSignal.any([attempt,AbortSignal.timeout(12000)])
    });
    const status:unknown=reply?.status;
    if(!current()||attempt.aborted)return "unavailable";
    return status==="matched"||status==="mismatch"||status==="missing"?status:"unavailable";
  }});
  ready();
  await dialog;
}
