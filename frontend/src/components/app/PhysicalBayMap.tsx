import { useEffect, useRef, useState } from "react";
import { HardDrive, RefreshCw, Settings, X } from "lucide-react";
import { callApi, getCsrfFromCookie } from "../../api";
import type { ArrayData, PhysicalDiskInventory, PhysicalBayLayout, PhysicalBayLayoutResponse } from "../../types";
import { FrostedCard } from "../FrostedCard";
import { SectionHeader } from "../SectionHeader";

type Layout=PhysicalBayLayout;
type Disk=PhysicalDiskInventory["devices"][number];
type Observation={inventory:PhysicalDiskInventory;arrayDevices:ArrayData["devices"]};
const blank=():Layout=>({columns:1,bays:[]});
const path=(d?:string)=>d?.startsWith("/dev/")?d:d?"/dev/"+d:"";
function DiskDetails({disk,observation}:{disk:Disk;observation:Observation}){
  const matches=observation.arrayDevices.filter(d=>path(d.device)===disk.path);
  const logical=matches.length===1?matches[0]:undefined;
  return <>
    <strong>{disk.model||disk.serial}</strong>
    <small>{logical?(logical.name||logical.id)+" · "+logical.role:"No matching logical array disk"}</small>
    <small>{[disk.size,disk.temperature===null?"":disk.temperature+" °C",disk.health].filter(Boolean).join(" · ")}</small>
    {logical&&!logical.isParity&&logical.usageKnown&&<small>{Math.round(logical.usagePercent)}% used (last observed)</small>}
    <small className="bay-serial">{disk.serial}</small>
  </>;
}
export function PhysicalBayMap({serverId,arrayDevices}:{serverId:string;arrayDevices:ArrayData["devices"]}){
  const [saved,setSaved]=useState<PhysicalBayLayoutResponse|null>(null);
  const layout=saved?.layout??blank();
  const [draft,setDraft]=useState<Layout|null>(null);
  const [draftRevision,setDraftRevision]=useState<string|null>(null);
  const [columns,setColumns]=useState("1");
  const [observation,setObservation]=useState<Observation|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [request,setRequest]=useState(0);
  const [layoutRequest,setLayoutRequest]=useState(0);
  const [layoutError,setLayoutError]=useState("");
  const [readingLayout,setReadingLayout]=useState(true);
  const [canEdit,setCanEdit]=useState(false);
  const [checkingAccess,setCheckingAccess]=useState(true);
  const [saving,setSaving]=useState(false);
  const [storageError,setStorageError]=useState("");
  const hasRequestedInventory=useRef(false);
  const saveController=useRef<AbortController|null>(null);
  const conflict=!!draft&&!!saved&&saved.revision!==draftRevision;
  const devicesRef=useRef(arrayDevices);
  useEffect(()=>{devicesRef.current=arrayDevices;},[arrayDevices]);
  useEffect(()=>{
    const abort=new AbortController(),headers={"x-unraid-server-id":serverId};
    setLayoutError("");setCheckingAccess(true);setReadingLayout(true);
    void callApi<PhysicalBayLayoutResponse>("/api/array/bays",{headers,signal:abort.signal})
      .then(value=>{if(abort.signal.aborted)return;if(value.serverId!==serverId||!Array.isArray(value.layout?.bays))throw Error("Saved layout unavailable.");setSaved(value);})
      .catch(()=>{if(!abort.signal.aborted)setLayoutError("Saved bay layout unavailable.");})
      .finally(()=>{if(!abort.signal.aborted)setReadingLayout(false);});
    void callApi<{canEdit:boolean}>("/api/array/bays/access",{headers,signal:abort.signal})
      .then(value=>{if(!abort.signal.aborted)setCanEdit(value.canEdit===true);})
      .catch(()=>{if(!abort.signal.aborted)setCanEdit(false);})
      .finally(()=>{if(!abort.signal.aborted)setCheckingAccess(false);});
    return()=>abort.abort();
  },[serverId,layoutRequest]);
  useEffect(()=>{
    if(saved?.layout.bays.length&&!hasRequestedInventory.current){hasRequestedInventory.current=true;setRequest(n=>n+1);}
  },[saved]);
  useEffect(()=>{
    const visible=()=>{if(document.visibilityState==="visible"&&!saveController.current)setLayoutRequest(n=>n+1);};
    document.addEventListener("visibilitychange",visible);
    return()=>{document.removeEventListener("visibilitychange",visible);saveController.current?.abort();};
  },[]);

  useEffect(()=>{
    if(!request)return;
    const controller=new AbortController();
    setLoading(true);setError("");
    void callApi<PhysicalDiskInventory>("/api/array/physical",{headers:{"x-unraid-server-id":serverId},signal:controller.signal,timeoutMs:35000})
      .then(inventory=>{
        if(controller.signal.aborted)return;
        if(inventory.serverId!==serverId||!Array.isArray(inventory.devices))throw Error("Physical disk inventory unavailable.");
        setObservation({inventory,arrayDevices:devicesRef.current});
      }).catch(()=>{if(!controller.signal.aborted)setError("Physical inventory unavailable.");})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[request,serverId]);
  const begin=()=>{
    if(!saved||!canEdit)return;
    setDraft({columns:layout.columns,bays:layout.bays.map(b=>({...b}))});setDraftRevision(saved.revision);setColumns(String(layout.columns));setStorageError("");
    if(!observation&&!loading){hasRequestedInventory.current=true;setRequest(n=>n+1);}
  };
  const refresh=()=>{setLayoutRequest(n=>n+1);if(layout.bays.length||draft){hasRequestedInventory.current=true;setRequest(n=>n+1);}};
  const save=async()=>{
    if(!draft||!saved||saving||readingLayout||conflict||!canEdit)return;
    const count=Number(columns);
    if(!Number.isSafeInteger(count)||count<1){setStorageError("Enter a positive whole number of columns.");return;}
    if(draft.bays.some(b=>!b.label.trim())){setStorageError("Name each bay before saving.");return;}
    const next={columns:count,bays:draft.bays.map(b=>({...b,label:b.label.trim()}))};
    const csrf=getCsrfFromCookie();
    if(!csrf){setStorageError("Owner session unavailable. Refresh access before saving.");return;}
    const abort=new AbortController();saveController.current=abort;setSaving(true);setStorageError("");
    try{
      const response=await callApi<PhysicalBayLayoutResponse>("/api/array/bays",{method:"PUT",headers:{"x-unraid-server-id":serverId,"x-csrf-token":csrf},body:JSON.stringify({revision:draftRevision,layout:next}),signal:abort.signal});
      if(abort.signal.aborted)return;
      if(response.serverId!==serverId)throw Error("Active server changed.");
      setSaved(response);setDraft(null);setStorageError("");
    }catch(err){
      if(!abort.signal.aborted){setStorageError(err instanceof Error?err.message:"Unable to save bay layout.");setLayoutRequest(n=>n+1);}
    }finally{if(saveController.current===abort){saveController.current=null;if(!abort.signal.aborted)setSaving(false);}}
  };
  const useLatest=()=>{if(!saved)return;setDraft({columns:saved.layout.columns,bays:saved.layout.bays.map(b=>({...b}))});setColumns(String(saved.layout.columns));setDraftRevision(saved.revision);setStorageError("");};
  const observed=observation?.inventory.devices??[];
  const assigned=new Set(layout.bays.flatMap(b=>b.serial?[b.serial]:[]));
  const unassigned=observed.filter(d=>!assigned.has(d.serial));
  const mapColumns=Math.min(layout.columns,Math.max(1,layout.bays.length));
  return <FrostedCard className="bay-map">
    <SectionHeader title="Physical drive bays" right={<div className="bay-actions">
      <button className="icon-button" aria-label="Refresh physical inventory" disabled={loading||saving} onClick={refresh}><RefreshCw size={16}/></button>
      <button className="icon-button" aria-label="Edit physical bays" disabled={!canEdit||!saved||saving} onClick={begin}><Settings size={17}/></button>
    </div>}/>
    {!saved&&!layoutError&&<small role="status">Loading saved physical bay layout…</small>}
    {layoutError&&<small role="alert">{layoutError}{saved?" · Showing last saved layout.":""}</small>}
    {saved&&!layout.bays.length&&<div className="row bay-empty"><small>No physical layout configured. Assign bays by disk serial, not logical disk number.</small><button disabled={!canEdit||saving} onClick={begin}>Configure bays</button></div>}
    {saved&&!canEdit&&<small>{checkingAccess?"Checking edit access…":"Owner access required to edit bays."}</small>}
    {(layout.bays.length>0||draft)&&<small className="bay-caption">{observation?"Inventory observed "+new Date(observation.inventory.updatedAt).toLocaleString():loading?"Reading physical inventory…":"No physical inventory yet."}{error?" · "+error+" Last known values retained.":""} · Shared server layout.</small>}
    {layout.bays.length>0&&<>
      <div className="bay-map-scroll"><div className="bay-grid" style={{gridTemplateColumns:`repeat(${mapColumns}, minmax(8rem,1fr))`}}>
        {layout.bays.map(bay=>{
          const disk=observed.find(d=>d.serial===bay.serial);
          return <article className="physical-bay" key={bay.id}>
            <header><HardDrive size={16}/><strong>{bay.label}</strong></header>
            {!bay.serial?<small>Unassigned bay</small>:disk&&observation?<DiskDetails disk={disk} observation={observation}/>:<><strong>{bay.serial}</strong><small>{observation?"Not in last inventory":"Awaiting inventory"}</small></>}
          </article>;
        })}
      </div></div>
      {unassigned.length>0&&<details className="bay-unmapped" open><summary>Unmapped physical disks ({unassigned.length})</summary><div className="bay-grid unmapped">{unassigned.map(d=><article key={d.serial} className="physical-bay">{observation&&<DiskDetails disk={d} observation={observation}/>}</article>)}</div></details>}
    </>}
    {draft&&<div className="bay-editor" role="dialog" aria-label="Edit physical bays">
      <div className="row"><h3>Edit physical drive bays</h3><button className="icon-button" aria-label="Close bay editor" disabled={saving} onClick={()=>setDraft(null)}><X size={17}/></button></div>
      <small>Add only bays that physically exist and choose their serial numbers. Rearranging labels or columns does not change Unraid's array configuration.</small>
      <label>Columns <input type="number" min="1" step="1" disabled={saving} value={columns} onChange={e=>setColumns(e.target.value)}/></label>
      <div className="bay-editor-list">
        {draft.bays.map((bay,i)=><div className="bay-editor-row" key={bay.id}>
          <input aria-label={`Bay ${i+1} label`} disabled={saving} value={bay.label} onChange={e=>setDraft(old=>old&&({...old,bays:old.bays.map(b=>b.id===bay.id?{...b,label:e.target.value}:b)}))}/>
          <select aria-label={`Bay ${i+1} disk serial`} disabled={saving} value={bay.serial} onChange={e=>setDraft(old=>old&&({...old,bays:old.bays.map(b=>b.id===bay.id?{...b,serial:e.target.value}:b)}))}>
            <option value="">Unassigned bay</option>
            {bay.serial&&!observed.some(d=>d.serial===bay.serial)&&<option value={bay.serial}>{bay.serial} (not in last inventory)</option>}
            {observed.filter(d=>d.serial===bay.serial||!draft.bays.some(b=>b.serial===d.serial)).map(d=><option key={d.serial} value={d.serial}>{d.model||d.path} · {d.serial}</option>)}
          </select>
          <button type="button" aria-label={`Move bay ${i+1} earlier`} disabled={saving||i===0} onClick={()=>setDraft(old=>{if(!old)return old;const bays=[...old.bays];[bays[i-1],bays[i]]=[bays[i],bays[i-1]];return {...old,bays};})}>↑</button>
          <button type="button" aria-label={`Move bay ${i+1} later`} disabled={saving||i===draft.bays.length-1} onClick={()=>setDraft(old=>{if(!old)return old;const bays=[...old.bays];[bays[i+1],bays[i]]=[bays[i],bays[i+1]];return {...old,bays};})}>↓</button>
          <button type="button" aria-label={`Remove bay ${i+1}`} disabled={saving} onClick={()=>setDraft(old=>old&&({...old,bays:old.bays.filter(b=>b.id!==bay.id)}))}>Remove</button>
        </div>)}
      </div>
      {storageError&&<p role="alert">{storageError}</p>}
      {conflict&&<div className="row"><small role="alert">Another device changed the saved bay layout. Your draft is preserved; reload the latest layout to start editing that revision.</small><button disabled={saving} onClick={useLatest}>Discard draft and load saved layout</button></div>}
      <div className="actions"><button type="button" disabled={saving} onClick={()=>setDraft(old=>old&&({...old,bays:[...old.bays,{id:crypto.randomUUID(),label:"",serial:""}]}))}>Add bay</button><button type="button" disabled={loading||saving} onClick={refresh}>Refresh disks</button><button type="button" disabled={saving} onClick={()=>setDraft(null)}>Cancel</button><button type="button" disabled={saving||readingLayout||conflict||!canEdit} onClick={()=>void save()}>{saving?"Saving…":"Save layout"}</button></div>
    </div>}
  </FrostedCard>;
}
