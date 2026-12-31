import type pg from 'pg';
export function createPg17TestServer(options?:{binRoot?:string;prefix?:string}):Promise<{
  directory:string;host:string;port:number;user:string;password:string;maintenanceUrl:string;
  tools:{pgDump:string;pgRestore:string;psql:string};connections:Set<pg.Client>;
  run(command:string,args:string[],database?:string,capture?:boolean):Promise<string>;
  connect(database?:string,role?:string):Promise<pg.Client>;
  close():Promise<void>;
}>;
