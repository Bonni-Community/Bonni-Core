import type {RequestHandler} from "@bonni/core-http";
import {z} from "zod";
import {getServerPrismaClient} from "../../../core/database/prisma.js";
import {env} from "../../../core/config/env.js";
import {getVerifiedRequestIdentity} from "../request-identity/request-identity-context.js";
import {guardModuleWrite} from "./erasure-write-barrier.js";
import {BindingError, compareOwnLicense, manageLicense, registrationDto} from "./driving-license.service.js";

export function licenseController(operation:"compare"|"status"|"manage"):RequestHandler {
  return async (req,res)=>{
    res.set("Cache-Control","no-store");
    const actor=getVerifiedRequestIdentity();
    if(!actor)return res.status(401).json({status:"unavailable"});
    try{
      const db=getServerPrismaClient("core");
      if(operation==="compare")return res.json(await compareOwnLicense(db,actor,req.body,env.MASTER_KEY));
      const id=z.string().min(1).max(200).parse(req.params.accountId);
      if(operation==="status")return res.json(await manageLicense(db,actor,id,undefined,env.MASTER_KEY));
      const change=registrationDto.parse(req.body);
      const result=await guardModuleWrite({},"registerDrivingLicense",[id,change.personId],()=>
        db.$transaction(tx=>manageLicense(tx,actor,id,change,env.MASTER_KEY),{isolationLevel:"Serializable"}));
      return res.json(result);
    }catch(error){
      const code=error&&typeof error==="object"&&"code" in error?error.code:"";
      const status=error instanceof BindingError?error.status:error instanceof z.ZodError?400:
        (code==="P2002"||code==="P2034"||code==="ERASURE_WRITE_BLOCKED")?409:503;
      return res.status(status).json({status:"unavailable",message:status===409
        ?"Zuordnung nicht möglich. Die Nummer ist schon vergeben oder der Eintrag wurde geändert."
        :"Führerscheinabgleich nicht verfügbar."});
    }
  };
}
