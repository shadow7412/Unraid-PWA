import {callApi,getCsrfFromCookie} from "../api";
import type {Tab} from "../types";

type Update={path:string[];value?:unknown;remove?:true};
function applyUpdates(previous:unknown,patch:unknown):unknown{
  if(!Array.isArray(patch))throw Error("Invalid telemetry delta");
  function change(root:unknown,update:Update,depth=0):unknown{
    if(depth===update.path.length){if(update.remove)throw Error("Invalid root removal");return update.value;}
    if(!root||typeof root!=="object"||Array.isArray(root))throw Error("Invalid telemetry path");
    const result={...(root as Record<string,unknown>)},key=update.path[depth];
    if(depth===update.path.length-1&&update.remove)delete result[key];
    else result[key]=change(result[key],update,depth+1);
    return result;
  }
  let result=previous;
  for(const proposed of patch){
    if(!proposed||typeof proposed!=="object"||!Array.isArray(proposed.path)||
      proposed.path.some((key:unknown)=>typeof key!=="string"||["__proto__","prototype","constructor"].includes(key))||
      (proposed.remove!==true&&!Object.prototype.hasOwnProperty.call(proposed,"value")))throw Error("Invalid telemetry delta");
    result=change(result,proposed);
  }
  return result;
}
type Options={serverId:string;view:Exclude<Tab,"terminal">;intervalMs:number;cores:boolean;
  signal:AbortSignal;onSession:(id:string|null)=>void;onSnapshot:(value:unknown)=>void;onFailure:()=>void};

/** No extra login, API key or terminal access. The existing same-origin
 * authenticated HTTP session issues an ephemeral one-use upgrade ticket. */
export async function connectTelemetry(options:Options):Promise<WebSocket|null>{
  const csrf=getCsrfFromCookie();
  if(!csrf||typeof WebSocket==="undefined")return null;
  try{
    const {ticket}=await callApi<{ticket:string}>("/api/telemetry/ticket",{
      method:"POST",headers:{"x-csrf-token":csrf},signal:options.signal,
      body:JSON.stringify({serverId:options.serverId,view:options.view,intervalMs:options.intervalMs,cores:options.cores}),
    });
    if(options.signal.aborted||typeof ticket!=="string"||!ticket)return null;
    const base=import.meta.env.VITE_API_BASE_URL??"";
    const url=new URL(base+"/api/telemetry/ws",window.location.href);
    url.protocol=url.protocol==="https:"?"wss:":"ws:";
    const ws=new WebSocket(url,["unraid.telemetry.v1","ticket."+ticket]);
    let failed=false,gotSnapshot=false,lastValue:unknown;
    const fail=()=>{
      if(failed||options.signal.aborted)return;failed=true;clearTimeout(deadline);options.onSession(null);ws.close();options.onFailure();
    };
    // The existing API timeout also bounds an unsupported or stuck WS upgrade.
    const deadline=window.setTimeout(fail,10_000);
    const stop=()=>{clearTimeout(deadline);options.onSession(null);ws.close();};
    options.signal.addEventListener("abort",stop,{once:true});
    ws.onclose=fail;ws.onerror=fail;
    ws.onmessage=event=>{
      if(failed||options.signal.aborted)return;
      try{
        const message=JSON.parse(String(event.data));
        if(message.type==="session"&&typeof message.id==="string"){options.onSession(message.id);return;}
        if(message.serverId!==options.serverId||message.view!==options.view)throw Error("Wrong telemetry subscription");
        if(message.type==="snapshot"){
          lastValue=message.value;if(!gotSnapshot){gotSnapshot=true;clearTimeout(deadline);}
        }else if(message.type==="delta"&&gotSnapshot)lastValue=applyUpdates(lastValue,message.patch);
        else throw Error("Invalid telemetry message");
        options.onSnapshot(lastValue);
      }catch{fail();}
    };
    return ws;
  }catch{return null;}
}
