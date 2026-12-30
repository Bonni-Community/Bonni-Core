import type {Client} from 'pg';
/** Executable DDL is validated by the existing isolated App contract parser. */
export interface AppSchemaColumn{name:string;type:string;required:boolean;definition:string}
export interface AppSchemaTable{name:string;columns:readonly AppSchemaColumn[];primaryKey:string;create:string}
export interface AppSchemaIndex{name:string;table:string;create:string;definition:string}
export interface AppSchemaConstraint{name:string;table:string;create:string}
export interface AppSchemaContract{version:1;domain:string;enums:readonly {name:string;values:readonly string[];create:string}[];tables:readonly AppSchemaTable[];indexes:readonly AppSchemaIndex[];constraints:readonly AppSchemaConstraint[]}
export interface AppSchemaForeignKeyTransition{name:string;table:string;fromTable:string;toTable:string;fromColumns:readonly string[];toColumns:readonly string[];columns:readonly string[]}
export interface AppSchemaUpgradePlan{
 schema:'bonni.app-schema-upgrade/v1';moduleKey:string;domain:string;id:string;lockId:number;
 source:{directory:string;sha256:string};contract:{file:string;sha256:string};anchors:readonly string[];
 bootstrap?:'empty-schema';emptyForeignKeyTransitions:readonly AppSchemaForeignKeyTransition[];obsoleteIndexes:readonly {name:string;table:string;definition:string;replacement:string}[];
}
export interface AppSchemaUpgradeMigration{id:string;sha256:string;plan:AppSchemaUpgradePlan;contract:AppSchemaContract}
export type AppSchemaUpgradeResult={applied:false;reason:'different-app-schema'|'already-applied'}|{
 applied:true;initialized:boolean;addedTables:number;addedColumns:number;addedEnumValues:number;
 repairedForeignKeys:number;validatedForeignKeys:number;reboundForeignKeys:number;
};
export function upgradeAppSchema(client:Pick<Client,'query'>,migration:AppSchemaUpgradeMigration|null|undefined):Promise<AppSchemaUpgradeResult>;
