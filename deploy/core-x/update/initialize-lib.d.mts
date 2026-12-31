export const MANAGED_VOLUME_ROOTS: Readonly<Record<string,string>>;
export function initializeManagedVolumes(input:{roots?:Readonly<Record<string,string>>;imageId:string;version:string;postgresMajor:number;owner?:{root:number;runtime:number;group:number;runtimeGroup:number}}):Promise<{initialized:true;profile:string;postgresMajor:number}>;
