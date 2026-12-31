const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
/** An explicit operator command; never inferred from boot or an environment flag. */
export function parseAppRealtimeAdmissionCommand(arguments_){
  if(!Array.isArray(arguments_)||arguments_.some(value=>typeof value!=='string'))throw Object.assign(Error('APP_REALTIME_COMMAND_INVALID'),{code:'APP_REALTIME_COMMAND_INVALID'});
  const selected=arguments_.filter(value=>value.startsWith('--realtime-admit'));
  if(!selected.length)return null;
  const match=selected.length===1&&/^--realtime-admit=(.+)$/.exec(selected[0]);
  if(arguments_.length!==1||!match||!UUID.test(match[1]))throw Object.assign(Error('APP_REALTIME_COMMAND_INVALID'),{code:'APP_REALTIME_COMMAND_INVALID'});
  return{operationId:match[1].toLowerCase()};
}
