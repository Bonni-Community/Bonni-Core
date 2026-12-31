/** Internal lifetime only. This grants no transition, signature or DB authority. */
export function createVereinTransitionStageLifetime(){
 let attempted=false,preparing=false,prepared=false,replayAttempted=false,closed=false;
 const fail=(code:string):never=>{throw Object.assign(new Error(code),{code});};
 return Object.freeze({
  async prepare<T>(work:()=>Promise<T>):Promise<T>{
   if(closed||attempted)fail('VEREIN_TRANSITION_STAGE_ALREADY_USED');
   attempted=true;preparing=true;
   try{const result=await work();prepared=true;return result;}finally{preparing=false;}
  },
  async replay<T>(work:()=>Promise<T>):Promise<T>{
   if(closed||preparing||!prepared||replayAttempted)fail('VEREIN_TRANSITION_REPLAY_NOT_READY');
   replayAttempted=true;preparing=true;
   try{return await work();}finally{preparing=false;}
  },
  async close(work:()=>Promise<void>):Promise<void>{
   if(closed)return;if(preparing)fail('VEREIN_TRANSITION_STAGE_PREPARING');
   closed=true;await work();
  },
 });
}
