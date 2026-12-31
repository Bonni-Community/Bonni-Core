import type {VerifiedVereinTransition} from './verein-dev43-transition-contract.mjs';
import type {VerifiedVereinRootCommand} from './verein-transition-root-issuer.mjs';
export const VEREIN_FILE_ROOTS:Readonly<{storage:'/var/lib/bonni/product/storage';runtime:'/var/lib/bonni/runtime';modules:'/opt/bonni/core/modules';licenses:'/var/lib/bonni/licenses'}>;
export function validateVereinFileProfile(authorization:VerifiedVereinTransition,profile:unknown,source:unknown):Readonly<{data:unknown[];profileSha256:string;sourceInventorySha256:string;userFilesSha256:string}>;
export function observeVereinTransitionFiles(command:VerifiedVereinRootCommand):Promise<Readonly<{schema:'bonni.verein-observed-user-file-content/v1';intentSha256:string;profileSha256:string;sourceInventorySha256:string;inventorySha256:string;observedContentMetadataSha256:string;hostExtendedAttributesVerificationRequired:true;fileCount:number}>>;
export function assertVereinObservedUserFiles(receipt:unknown,command:VerifiedVereinRootCommand):unknown;
