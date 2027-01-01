import type {VerifiedVereinTransition} from './verein-dev43-transition-contract.mjs';
export const VEREIN_COMMAND_ROLE:Readonly<Record<'rehearse'|'prepare-seal'|'seal'|'recover-rehearsal'|'promote'|'recover','rehearsal'|'promote'>>;
export const VEREIN_TRANSITION_CODE_FILES:readonly string[];
declare const rootBrand:unique symbol;
export interface VerifiedVereinRootCommand{readonly schema:'bonni.verein-verified-supervisor-command/v1';readonly operationId:string;readonly environment:'verein';readonly command:keyof typeof VEREIN_COMMAND_ROLE;readonly role:'rehearsal'|'promote';readonly intentSha256:string;readonly supervisorPlanSha256:string;readonly profileSha256:string;readonly coreIntegritySha256:string;readonly [rootBrand]:true}
export function assertVereinRootProcess():void;
export function validateVereinCommand(command:string,operationId:string):'rehearsal'|'promote';
export function readVereinPrivateRecord(filename:string,maximum?:number):Promise<{bytes:Buffer;value:any}>;
export function selectVereinSupervisorProfile(authorization:VerifiedVereinTransition,plan:unknown,command:string,operationId:string):Readonly<{role:'rehearsal'|'promote';profile:unknown;supervisorPlanSha256:string;profileSha256:string}>;
export function vereinTransitionCodeDigest(coreRoot:string):Promise<string>;
export function issueVereinRootCommand(command:string,operationId:string):Promise<VerifiedVereinRootCommand>;
export function assertVereinRootCommand(value:unknown):{authorization:VerifiedVereinTransition;envelope:unknown;plan:unknown;profile:any;original:{root:string;version:string;keyId:string};packageManifest:unknown};
export function validateVereinSupervisorLease(command:VerifiedVereinRootCommand,lease:unknown,identity:unknown,options?:{now?:Date}):true;
export function assertVereinWriterFence(command:VerifiedVereinRootCommand):Promise<true>;
export function createVereinSupervisedResult(command:VerifiedVereinRootCommand,evidence:Record<string,string>):Readonly<Record<string,unknown>>;
