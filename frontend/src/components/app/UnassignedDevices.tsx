import { useEffect,useState } from "react";
import { HardDrive,RefreshCw } from "lucide-react";
import { callApi } from "../../api";
import type { UnassignedDevices as Response } from "../../types";
import { IconRow } from "../IconRow";

export function UnassignedDevices({serverId}:{serverId:string|null}){
  const [data,setData]=useState<Response|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    setData(old=>old?.serverId===serverId?old:null);setError("");
    if(!serverId){setLoading(false);return;}
    const abort=new AbortController();
    setLoading(true);
    // Native disk inventory is intentionally loaded only when Storage is open
    // rather than delaying every dashboard poll; it can take several seconds.
    callApi<Response>("/api/array/unassigned",{headers:{"x-unraid-server-id":serverId},signal:abort.signal,timeoutMs:20000})
      .then(value=>{if(!abort.signal.aborted){if(value.serverId!==serverId||!Array.isArray(value.devices))throw new Error("Disk inventory unavailable.");if(value.source==="unavailable"){setError("Unassigned inventory unavailable.");setData(old=>old?.serverId===serverId?old:value);}else setData(value);}})
      .catch(err=>{if(!abort.signal.aborted)setError(err instanceof Error?err.message:"Unable to load unassigned devices.");})
      .finally(()=>{if(!abort.signal.aborted)setLoading(false);});
    return()=>abort.abort();
  },[serverId,retry]);
  return <>
    <div className="row"><small>{data?.source==="plugin"?"Unassigned Devices plugin · whole disks":data?.source==="api"?"Assignable disks reported by Unraid API":"Discover unassigned local disks"}</small>
      <button type="button" className="icon-button notification-archive" title="Refresh unassigned devices" aria-label="Refresh unassigned devices" disabled={loading||!serverId} onClick={()=>setRetry(n=>n+1)}><RefreshCw size={16}/></button>
    </div>
    {loading&&<p role="status">Loading disk inventory…</p>}
    {error&&<p role="alert">{error}{data?.devices.length?" · Showing last known inventory.":""}</p>}
    {data?.source==="unavailable"&&<p>Unassigned device inventory is not available from this server.</p>}
    {data&&data.source!=="unavailable"&&!data.devices.length&&<small>No {data.source==="api"?"assignable":"unassigned"} disks reported.</small>}
    {data?.serverId===serverId&&data.devices.map(d=><div key={d.path} className="list-item">
      <div className="row"><strong>{d.model||d.path}</strong><small>{d.path}</small></div>
      <div className="array-grid">
        {d.size&&<IconRow label="Size" value={d.size} icon={HardDrive}/>}
        {d.interfaceType&&<IconRow label="Interface" value={d.interfaceType}/>}
        {d.health&&<IconRow label="SMART" value={d.health}/>}
      </div>
      <small>Mount status and filesystem usage are not supplied by this inventory.</small>
    </div>)}
  </>;
}
