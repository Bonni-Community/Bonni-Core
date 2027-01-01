export function getManagedEmergencyReadiness(environment?:NodeJS.ProcessEnv):Promise<null|{ready:boolean;securityDenied?:boolean;code?:string;domains?:number}>;
export function provisionManagedEmergencyRouting(options:{stateRoot:string;masterKey:string;maintenanceUrl:string;postgresMajor:number;verifyWritersStopped:()=>Promise<void>;connectionsFenced?:boolean}):Promise<{ready:true;domains:number}>;
export function prepareManagedEmergency(options:{sourceRoot?:string;stateRoot?:string;masterKey:string;environment?:NodeJS.ProcessEnv}):Promise<{readerDomains:number}>;

export function provisionInitialManagedEmergency(options:{context:any;postgresMajor:number;verifyWritersStopped:()=>Promise<void>}):Promise<{ready:true;postgresMajor:number}>;
