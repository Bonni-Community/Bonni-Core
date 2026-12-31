import http,{Router,type Request,type Response,type NextFunction} from '@bonni/core-http';
import {randomUUID} from 'node:crypto';
import {UsbError,usbPath,usbVolumes,usbFileTransport,type UsbVolume} from './usb-client.js';
type Row={id:string;ownerId:string;name:string;volumeId:string;readOnly:boolean;revision:number;createdAt:string;updatedAt:string};
type Options={prisma?:any;volumes?:()=>UsbVolume[];transport?:Omit<typeof usbFileTransport,'available'>&{available?:(volume:UsbVolume)=>Promise<boolean>};newId?:()=>string};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const PREFIX='personal-usb:';
const fail=(code:string):never=>{throw new UsbError(code);};
function ownerId(value:unknown):string{if(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(value))return fail('USB_ACCESS_DENIED');return value;}
function connectionId(value:unknown):string{if(typeof value!=='string'||!UUID.test(value))return fail('USB_REQUEST_INVALID');return value;}
function prefix(owner:string){return PREFIX+ownerId(owner)+':';}
function record(input:unknown,owner:string,id:string):Row{const row=input as Row;if(!row||row.ownerId!==owner||row.id!==id||typeof row.name!=='string'||!row.name.trim()||row.name.length>100||typeof row.volumeId!=='string'||!/^[A-Za-z0-9_-]{1,64}$/u.test(row.volumeId)||typeof row.readOnly!=='boolean'||!Number.isSafeInteger(row.revision)||row.revision<1)return fail('USB_OPERATION_FAILED');return structuredClone(row);}
function config(input:unknown){if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['name','volumeId','readOnly'].includes(key)))return fail('USB_REQUEST_INVALID');const row=input as Record<string,unknown>;if(typeof row.name!=='string'||!row.name.trim()||row.name.length>100||/[\u0000-\u001f\u007f]/u.test(row.name)||typeof row.volumeId!=='string'||!/^[A-Za-z0-9_-]{1,64}$/u.test(row.volumeId)||row.readOnly!==undefined&&typeof row.readOnly!=='boolean')return fail('USB_REQUEST_INVALID');return{name:row.name.trim(),volumeId:row.volumeId,readOnly:row.readOnly!==false};}
export function createUsbConnectionService(options:Options={}){
 let databaseValue=options.prisma;
 const database=async()=>databaseValue??=(await import('../../../../core/database/database.js')).getServerPrismaClient('core');
 const transport=options.transport??usbFileTransport;
 const volumes=options.volumes??(()=>usbVolumes());
 async function assertOwner(owner:string,client?:any){ownerId(owner);client??=await database();const account=await client.account.findUnique({where:{id:owner},select:{id:true,isActive:true,type:true,personId:true}});if(!account?.isActive||account.id!==owner||!['MEMBER','ADMIN'].includes(account.type)||!account.personId)fail('USB_ACCESS_DENIED');}
 const permitted=(owner:string)=>volumes().filter(volume=>volume.accounts.includes('*')||volume.accounts.includes(owner));
 const volumeFor=(owner:string,id:string)=>{const volume=permitted(owner).find(value=>value.id===id);if(!volume)throw new UsbError('USB_ACCESS_DENIED');return volume;};
 async function published(owner:string){await assertOwner(owner);const result=[];for(const volume of permitted(owner)){let available=false;try{if(transport.available)available=await transport.available(volume);else{await transport.probe({...volume,readOnly:true});available=true;}}catch{}result.push({id:volume.id,label:volume.label,readOnly:volume.readOnly,available});}return result;}
 async function transaction(work:(tx:any)=>Promise<void>){const client=await database();if(typeof client.$transaction!=='function')fail('USB_OPERATION_FAILED');for(let attempt=0;attempt<3;attempt++){try{await client.$transaction(work,{isolationLevel:'Serializable'});return;}catch(error){if((error as{code?:string}).code!=='P2034'||attempt===2)throw error;}}}
 async function loaded(owner:string,id:string,write=false){await assertOwner(owner);connectionId(id);const stored=await (await database()).systemSetting.findUnique({where:{key:prefix(owner)+id},select:{value:true}});if(!stored)fail('USB_NOT_FOUND');const row=record(stored.value,owner,id),volume=volumeFor(owner,row.volumeId);if(write&&(volume.readOnly||row.readOnly))fail('USB_READ_ONLY');return{row,volume:{...volume,readOnly:volume.readOnly||row.readOnly}};}
 const dto=(row:Row,available:boolean,volume?:UsbVolume)=>({id:row.id,name:row.name,volumeId:row.volumeId,readOnly:row.readOnly||volume?.readOnly===true,revision:row.revision,createdAt:row.createdAt,updatedAt:row.updatedAt,available});
 async function entries(owner:string,id:string,path:unknown){const value=await loaded(owner,id);const relative=usbPath(path??'');return{connection:dto(value.row,true,value.volume),path:relative,entries:await transport.list(value.volume,relative),capabilities:{upload:!value.volume.readOnly,rename:!value.volume.readOnly,folderDelete:!value.volume.readOnly,atomicNoReplace:false}};}
 return{
  async volumes(owner:string){const result=await published(owner);return{volumes:result,configured:result.length>0};},
  async list(owner:string){const result=await published(owner),rows=await (await database()).systemSetting.findMany({where:{key:{startsWith:prefix(owner)}},select:{key:true,value:true}});return{connections:rows.map((entry:any)=>{const row=record(entry.value,owner,connectionId(entry.key.slice(prefix(owner).length))),volume=permitted(owner).find(item=>item.id===row.volumeId);return dto(row,result.some(value=>value.id===row.volumeId&&value.available),volume);}),volumes:result,configured:result.length>0};},
  async test(owner:string,input:unknown){await assertOwner(owner);const value=config(input),volume=volumeFor(owner,value.volumeId);return transport.probe({...volume,readOnly:volume.readOnly||value.readOnly});},
  async create(owner:string,input:unknown){await assertOwner(owner);const value=config(input),volume=volumeFor(owner,value.volumeId);await transport.probe({...volume,readOnly:volume.readOnly||value.readOnly});const id=connectionId(options.newId?.()??randomUUID()),time=new Date().toISOString(),row:Row={...value,id,ownerId:owner,revision:1,createdAt:time,updatedAt:time};await transaction(async tx=>{await assertOwner(owner,tx);const count=await tx.systemSetting.count({where:{key:{startsWith:prefix(owner)}}});if(count>=100)fail('USB_OUTPUT_LIMIT');await tx.systemSetting.create({data:{key:prefix(owner)+id,value:row}});});return{connection:dto(row,true,volume)};},
  async disconnect(owner:string,id:string,revision:number){connectionId(id);if(!Number.isSafeInteger(revision)||revision<1)fail('USB_REQUEST_INVALID');await transaction(async tx=>{await assertOwner(owner,tx);const result=await tx.systemSetting.deleteMany({where:{key:prefix(owner)+id,value:{path:['revision'],equals:revision}}});if(result.count!==1)fail('USB_CHANGED');});return{ok:true};},
  entries,
  async download(owner:string,id:string,path:unknown){const value=await loaded(owner,id),relative=usbPath(path,false);return{bytes:await transport.download(value.volume,relative),name:relative.split('/').at(-1)!};},
  async upload(owner:string,id:string,path:unknown,bytes:Buffer){const value=await loaded(owner,id,true);await transport.upload(value.volume,usbPath(path,false),bytes);return{ok:true};},
  async mkdir(owner:string,id:string,path:unknown){const value=await loaded(owner,id,true);await transport.mkdir(value.volume,usbPath(path,false));return{ok:true};},
  async rename(owner:string,id:string,from:unknown,to:unknown){const value=await loaded(owner,id,true);await transport.rename(value.volume,usbPath(from,false),usbPath(to,false));return{ok:true};},
  async remove(owner:string,id:string,path:unknown,kind:'file'|'directory'){const value=await loaded(owner,id,true);await transport.remove(value.volume,usbPath(path,false),kind);return{ok:true};},
 };
}
export function createUsbConnectionsRouter(serviceValue?:ReturnType<typeof createUsbConnectionService>,options:{authenticate?:(req:Request,res:Response,next:NextFunction)=>unknown}={}){
 const router=Router();let service=serviceValue;const current=()=>service??=createUsbConnectionService();router.use(options.authenticate??(async(req,res,next)=>{const {requireAuth}=await import('../../../../platform/security/identity/middleware/requireAuth.js');return requireAuth(req,res,next);}));
 const handle=(work:(req:Request,res:Response,owner:string)=>Promise<unknown>,status=200)=>async(req:Request,res:Response)=>{res.set('Cache-Control','no-store');try{const result=await work(req,res,ownerId(req.auth?.accountId));if(!res.headersSent)res.status(status).json(result);}catch(error){const value=error instanceof UsbError?error:new UsbError('USB_OPERATION_FAILED');if(!res.headersSent)res.status(value.statusCode).json({error:{code:value.code,message:value.message}});}};
 function query(req:Request,keys:string[]){if(Object.entries(req.query??{}).some(([key,value])=>!keys.includes(key)||typeof value!=='string'))fail('USB_REQUEST_INVALID');return(req.query??{})as Record<string,string>;}
 function body(req:Request,keys:string[]){if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)||Object.keys(req.body).some(key=>!keys.includes(key))||keys.some(key=>typeof req.body[key]!=='string'))fail('USB_REQUEST_INVALID');return req.body as Record<string,string>;}
 const json=http.json({limit:'16kb',inflate:false});
 router.get('/',handle(async(req,_res,owner)=>{query(req,[]);return current().list(owner);}));
 router.get('/volumes',handle(async(req,_res,owner)=>{query(req,[]);return current().volumes(owner);}));
 router.post('/test',json,handle(async(req,_res,owner)=>{query(req,[]);return current().test(owner,req.body);}));
 router.post('/',json,handle(async(req,_res,owner)=>{query(req,[]);return current().create(owner,req.body);},201));
 router.delete('/:id',handle(async(req,_res,owner)=>{query(req,[]);const value=req.get('If-Match');if(typeof value!=='string'||!/^"[1-9][0-9]{0,14}"$/u.test(value)||req.body!==undefined||Number(req.get('Content-Length')??0)>0||req.get('transfer-encoding'))fail('USB_REQUEST_INVALID');return current().disconnect(owner,String(req.params.id),Number(value!.slice(1,-1)));}));
 router.get('/:id/entries',handle(async(req,_res,owner)=>{const q=query(req,['path']);return current().entries(owner,String(req.params.id),q.path??'');}));
 router.get('/:id/download',handle(async(req,res,owner)=>{const q=query(req,['path']),result=await current().download(owner,String(req.params.id),q.path);res.set('Content-Disposition',`attachment; filename="USB-Datei"; filename*=UTF-8''${encodeURIComponent(result.name).replace(/[!'()*]/gu,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())}`);res.set('X-Content-Type-Options','nosniff');res.type('application/octet-stream').send(result.bytes);}));
 router.post('/:id/upload',http.raw({type:'application/octet-stream',limit:25*1024*1024,inflate:false}),handle(async(req,_res,owner)=>{const q=query(req,['path']);if(!Buffer.isBuffer(req.body)||req.get('Content-Encoding'))fail('USB_REQUEST_INVALID');return current().upload(owner,String(req.params.id),q.path,req.body);}));
 router.post('/:id/folders',json,handle(async(req,_res,owner)=>{query(req,[]);return current().mkdir(owner,String(req.params.id),body(req,['path']).path);}));
 router.post('/:id/rename',json,handle(async(req,_res,owner)=>{query(req,[]);const value=body(req,['from','to']);return current().rename(owner,String(req.params.id),value.from,value.to);}));
 router.delete('/:id/entry',handle(async(req,_res,owner)=>{const q=query(req,['path','kind']);if(!['file','directory'].includes(q.kind??'')||req.body!==undefined||Number(req.get('Content-Length')??0)>0||req.get('Transfer-Encoding'))fail('USB_REQUEST_INVALID');return current().remove(owner,String(req.params.id),q.path,q.kind as'file'|'directory');}));
 return router;
}
export const usbConnectionsRouter=createUsbConnectionsRouter();
