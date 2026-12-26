import { useEffect, useRef, useState } from "react";
import { HardDrive, RefreshCw, Settings, X } from "lucide-react";
import { callApi } from "../../api";
import type { ArrayData, PhysicalDiskInventory } from "../../types";
import { FrostedCard } from "../FrostedCard";
import { SectionHeader } from "../SectionHeader";

type Bay={id:string;label:string;serial:string};
type Layout={columns:number;bays:Bay[]};
type Disk=PhysicalDiskInventory["devices"][number];
type Observation={inventory:PhysicalDiskInventory;arrayDevices:ArrayData["devices"]};
const blank=():Layout=>({columns:1,bays:[]});
function load(key:string):Layout{
  try{
    const v=JSON.parse(localStorage.getItem(key)??"null");
    if(!v||!Number.isSafeInteger(v.columns)||v.columns<1||!Array.isArray(v.bays))return blank();
    const valid=v.bays.every((b:Bay)=>typeof b.id==="string"&&typeof b.label==="string"&&typeof b.serial==="string");
    const unique=new Set(v.bays.flatMap((b:Bay)=>b.serial?[b.serial]:[]));
    if(!valid||unique.size!==v.bays.filter((b:Bay)=>b.serial).length)return blank();
    return v;
  }catch{return blank();}
}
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
export function PhysicalBayMap({serverId,serverBaseUrl,arrayDevices}:{serverId:string;serverBaseUrl:string;arrayDevices:ArrayData["devices"]}){
  // Prototype only: one device-local map per actual saved server endpoint.
  const key="unraid-pwa-bays:"+JSON.stringify([serverId,serverBaseUrl]);
  const [layout,setLayout]=useState<Layout>(()=>load(key));
  const [draft,setDraft]=useState<Layout|null>(null);
  const [columns,setColumns]=useState("1");
  const [observation,setObservation]=useState<Observation|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [request,setRequest]=useState(layout.bays.length?1:0);
  const [storageError,setStorageError]=useState("");
  const devicesRef=useRef(arrayDevices);
  useEffect(()=>{devicesRef.current=arrayDevices;},[arrayDevices]);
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
  const begin=()=>{setDraft({columns:layout.columns,bays:layout.bays.map(b=>({...b}))});setColumns(String(layout.columns));setStorageError("");if(!observation&&!loading)setRequest(n=>n+1);};
  const refresh=()=>setRequest(n=>n+1);
  const save=()=>{
    if(!draft)return;
    const count=Number(columns);
    if(!Number.isSafeInteger(count)||count<1){setStorageError("Enter a positive whole number of columns.");return;}
    if(draft.bays.some(b=>!b.label.trim())){setStorageError("Name each bay before saving.");return;}
    const next={columns:count,bays:draft.bays.map(b=>({...b,label:b.label.trim()}))};
    try{localStorage.setItem(key,JSON.stringify(next));setLayout(next);setDraft(null);setStorageError("");}
    catch{setStorageError("Unable to save the local bay map.");}
  };
  const observed=observation?.inventory.devices??[];
  const assigned=new Set(layout.bays.flatMap(b=>b.serial?[b.serial]:[]));
  const unassigned=observed.filter(d=>!assigned.has(d.serial));
  const mapColumns=Math.min(layout.columns,Math.max(1,layout.bays.length));
  return <FrostedCard className="bay-map">
    <SectionHeader title="Physical drive bays" right={<div className="bay-actions">
      {layout.bays.length>0&&<button className="icon-button" aria-label="Refresh physical inventory" disabled={loading} onClick={refresh}><RefreshCw size={16}/></button>}
      <button className="icon-button" aria-label="Edit physical bays" onClick={begin}><Settings size={17}/></button>
    </div>}/>
    {!layout.bays.length&&<div className="row bay-empty"><small>No physical layout configured. Assign bays by disk serial, not logical disk number.</small><button onClick={begin}>Configure bays</button></div>}
    {(layout.bays.length>0||draft)&&<small className="bay-caption">{observation?"Inventory observed "+new Date(observation.inventory.updatedAt).toLocaleString():loading?"Reading physical inventory…":"No physical inventory yet."}{error?" · "+error+" Last known values retained.":""} · Prototype saved on this device.</small>}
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
      <div className="row"><h3>Edit physical drive bays</h3><button className="icon-button" aria-label="Close bay editor" onClick={()=>setDraft(null)}><X size={17}/></button></div>
      <small>Add only bays that physically exist and choose their serial numbers. Rearranging labels or columns does not change Unraid's array configuration.</small>
      <label>Columns <input type="number" min="1" step="1" value={columns} onChange={e=>setColumns(e.target.value)}/></label>
      <div className="bay-editor-list">
        {draft.bays.map((bay,i)=><div className="bay-editor-row" key={bay.id}>
          <input aria-label={`Bay ${i+1} label`} value={bay.label} onChange={e=>setDraft(old=>old&&({...old,bays:old.bays.map(b=>b.id===bay.id?{...b,label:e.target.value}:b)}))}/>
          <select aria-label={`Bay ${i+1} disk serial`} value={bay.serial} onChange={e=>setDraft(old=>old&&({...old,bays:old.bays.map(b=>b.id===bay.id?{...b,serial:e.target.value}:b)}))}>
            <option value="">Unassigned bay</option>
            {bay.serial&&!observed.some(d=>d.serial===bay.serial)&&<option value={bay.serial}>{bay.serial} (not in last inventory)</option>}
            {observed.filter(d=>d.serial===bay.serial||!draft.bays.some(b=>b.serial===d.serial)).map(d=><option key={d.serial} value={d.serial}>{d.model||d.path} · {d.serial}</option>)}
          </select>
          <button type="button" aria-label={`Move bay ${i+1} earlier`} disabled={i===0} onClick={()=>setDraft(old=>{if(!old)return old;const bays=[...old.bays];[bays[i-1],bays[i]]=[bays[i],bays[i-1]];return {...old,bays};})}>↑</button>
          <button type="button" aria-label={`Move bay ${i+1} later`} disabled={i===draft.bays.length-1} onClick={()=>setDraft(old=>{if(!old)return old;const bays=[...old.bays];[bays[i+1],bays[i]]=[bays[i],bays[i+1]];return {...old,bays};})}>↓</button>
          <button type="button" aria-label={`Remove bay ${i+1}`} onClick={()=>setDraft(old=>old&&({...old,bays:old.bays.filter(b=>b.id!==bay.id)}))}>Remove</button>
        </div>)}
      </div>
      {storageError&&<p role="alert">{storageError}</p>}
      <div className="actions"><button type="button" onClick={()=>setDraft(old=>old&&({...old,bays:[...old.bays,{id:crypto.randomUUID(),label:"",serial:""}]}))}>Add bay</button><button type="button" disabled={loading} onClick={refresh}>Refresh disks</button><button type="button" onClick={()=>setDraft(null)}>Cancel</button><button type="button" onClick={save}>Save layout</button></div>
    </div>}
  </FrostedCard>;
}
