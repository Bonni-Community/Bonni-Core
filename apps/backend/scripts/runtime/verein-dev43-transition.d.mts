import type {VerifiedVereinTransition,VereinTransitionIntent} from './verein-dev43-transition-contract.mjs';
export function rehearseVereinDev43Transition(input:{envelope:unknown;observedSourceEvidence:VereinTransitionIntent['sourceEvidence'];observedTargetImageId:string;assertWriterFence:()=>Promise<void>;rootCommand?:unknown}):Promise<Readonly<{schema:'bonni.verein-dev43-rehearsal-pending/v1';intentSha256:string;state:'awaiting-exact-source-runtime-rollback-proof';journalSha256:string;liveReady:false}>>;
export function inspectVereinRehearsalJournal(authorization:VerifiedVereinTransition,journal:unknown):Readonly<{schema:'bonni.verein-dev43-rehearsal-receipt/v1';operationId:string;intentSha256:string;journalSha256:string;finalEntrySha256:string}>;

export function executeVereinSupervisedCommand(command:unknown):Promise<Readonly<Record<string,unknown>>>;
