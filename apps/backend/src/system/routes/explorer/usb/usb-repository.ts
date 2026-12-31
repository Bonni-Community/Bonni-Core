/** Erasure only: deletes local selections, never USB contents or device roots. */
function filter(accountIds:readonly string[]){
 if(!Array.isArray(accountIds)||accountIds.length>100||accountIds.some(id=>typeof id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(id)))throw new Error('USB_ERASURE_SCOPE_INVALID');
 return{OR:[...new Set(accountIds)].map(id=>({key:{startsWith:`personal-usb:${id}:`}}))};
}
export async function erasePersonalUsbConnections(database:any,accountIds:readonly string[]){const where=filter(accountIds);if(where.OR.length)await database.systemSetting.deleteMany({where});}
export async function verifyPersonalUsbConnectionsErased(database:any,accountIds:readonly string[]){const where=filter(accountIds);return!where.OR.length||await database.systemSetting.count({where})===0;}
