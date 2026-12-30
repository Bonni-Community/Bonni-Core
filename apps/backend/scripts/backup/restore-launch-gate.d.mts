export interface RestoreBootOptions{backendRoot?:string;environment?:NodeJS.ProcessEnv;currentDirectory?:string}
export function inspectRestoreBootStateSync(options?:RestoreBootOptions):{state:'blocked'|'completed'|'clear';handoffRequired:boolean;reason?:string};
export function assertRestoreBootAllowedSync(options?:RestoreBootOptions):{state:'blocked'|'completed'|'clear';handoffRequired:boolean;reason?:string};
