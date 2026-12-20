import {createHmac, randomUUID, timingSafeEqual} from "node:crypto";
import type {Prisma} from "@prisma/client";
import {z} from "zod";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const comparisonDto = z.object({digest}).strict();
export const registrationDto = z.discriminatedUnion("action", [
  z.object({action:z.literal("register"), personId:z.string().min(1).max(200), digest, originalChecked:z.literal(true), revision:z.string().uuid().nullable()}).strict(),
  z.object({action:z.literal("remove"), personId:z.string().min(1).max(200), revision:z.string().uuid()}).strict()
]);
export type Registration = z.infer<typeof registrationDto>;
export type Actor = Readonly<{accountId:string; personId:string|null}>;
type Database = Pick<Prisma.TransactionClient,"account"|"drivingLicenseBinding">;
export class BindingError extends Error {
  constructor(public readonly status:403|409){super("DRIVING_LICENSE_BINDING_UNAVAILABLE");}
}
function comparator(key:string, value:string){
  return createHmac("sha256",key).update("bonni.works.field5.v1\0").update(value).digest("hex");
}
async function account(db:Database,id:string){
  return db.account.findUnique({where:{id},select:{id:true,personId:true,type:true,isActive:true,isSandbox:true,personAccountRole:true,
    drivingLicense:{select:{personId:true,revision:true,comparator:true}}}});
}
function personal(row:Awaited<ReturnType<typeof account>>){
  return !!row?.personId && row.isActive && !row.isSandbox && row.personAccountRole==="PRIMARY" && (row.type==="MEMBER"||row.type==="ADMIN");
}
// Called only with the verified signed-in identity. There is no lookup by card number.
export async function compareOwnLicense(db:Database, actor:Actor, raw:unknown, key:string){
  const {digest}=comparisonDto.parse(raw);
  const own=await account(db,actor.accountId);
  if(!own||!personal(own)||own.personId!==actor.personId)throw new BindingError(403);
  const saved=own.drivingLicense;
  if(!saved||saved.personId!==own.personId)return {status:"missing"} as const;
  const same=timingSafeEqual(Buffer.from(saved.comparator,"hex"),Buffer.from(comparator(key,digest),"hex"));
  return {status:same?"matched":"mismatch"} as const;
}
// Invoked by the SYSTEM_ADMIN route in a serializable transaction. A revision
// from the status response protects against a stale edit from another administrator.
export async function manageLicense(db:Database,actor:Actor,id:string,change:Registration|undefined,key:string){
  const target=await account(db,id);
  if(!target?.personId||actor.accountId===id||actor.personId===target.personId||target.isSandbox||
    target.personAccountRole!=="PRIMARY"||!["ADMIN","MEMBER"].includes(target.type))throw new BindingError(403);
  const personId=target.personId, current=target.drivingLicense;
  if(current&&current.personId!==personId)throw new BindingError(409);
  if(!change)return {revision:current?.revision??null,personId};
  if(personId!==change.personId||(current?.revision??null)!==change.revision)throw new BindingError(409);
  if(change.action==="remove"){
    const deleted=await db.drivingLicenseBinding.deleteMany({where:{accountId:id,personId,revision:change.revision}});
    if(deleted.count!==1)throw new BindingError(409);
    return {revision:null,personId};
  }
  if(!personal(target))throw new BindingError(403);
  const revision=randomUUID(), data={comparator:comparator(key,change.digest),revision};
  if(current){
    const changed=await db.drivingLicenseBinding.updateMany({where:{accountId:id,personId,revision:current.revision},data});
    if(changed.count!==1)throw new BindingError(409);
  }else await db.drivingLicenseBinding.create({data:{...data,accountId:id,personId}});
  return {revision,personId};
}
