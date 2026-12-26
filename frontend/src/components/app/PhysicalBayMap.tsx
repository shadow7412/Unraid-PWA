import { useEffect, useRef, useState } from "react";
import { HardDrive, RefreshCw, Settings, X } from "lucide-react";
import { callApi, getCsrfFromCookie } from "../../api";
import type { ArrayData, PhysicalDiskInventory, PhysicalBayLayout, PhysicalBayLayoutResponse } from "../../types";
import { FrostedCard } from "../FrostedCard";
import { SectionHeader } from "../SectionHeader";
import {fitsBayRequest,gridDimensions,gridRows,makeBayGrid} from "../../lib/bayGrid";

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
    {logical&&!logical.isParity&&logical.usageKnown&&<small>{Math.round(logical.usagePercent)}% used</small>}
    <small className="bay-serial">{disk.serial}</small>
  </>;
}
export function PhysicalBayMap({serverId,arrayDevices}:{serverId:string;arrayDevices:ArrayData["devices"]}){
  const [saved,setSaved]=useState<PhysicalBayLayoutResponse|null>(null);
  const layout=saved?.layout??blank();
  const [draft,setDraft]=useState<Layout|null>(null);
  const [draftRevision,setDraftRevision]=useState<string|null>(null);
  const [rows,setRows]=useState("");
  const [columns,setColumns]=useState("");
  const [removedAssignments,setRemovedAssignments]=useState(0);
  const [now,setNow]=useState(Date.now);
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
  const dimensions=gridDimensions(rows,columns);
  const gridIsCurrent=!!draft&&"rows" in dimensions&&dimensions.rows===gridRows(draft)&&dimensions.columns===draft.columns&&draft.bays.length===dimensions.rows*dimensions.columns;
  const devicesRef=useRef(arrayDevices);
  useEffect(()=>{devicesRef.current=arrayDevices;},[arrayDevices]);
  useEffect(()=>{
    if(!observation)return;
    setNow(Date.now());const id=window.setInterval(()=>setNow(Date.now()),1000);
    return()=>window.clearInterval(id);
  },[observation]);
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
  const editSaved=(source:PhysicalBayLayout,revision:string|null)=>{
    setDraft({columns:source.columns,bays:source.bays.map((b,index)=>({...b,label:"Bay "+(index+1)}))});
    setDraftRevision(revision);setRows(source.bays.length?String(gridRows(source)):"");setColumns(source.bays.length?String(source.columns):"");
    setRemovedAssignments(0);setStorageError("");
  };
  const begin=()=>{
    if(!saved||!canEdit)return;
    editSaved(layout,saved.revision);
    if(!observation&&!loading){hasRequestedInventory.current=true;setRequest(n=>n+1);}
  };
  const applyGrid=()=>{
    if(!draft||!("rows" in dimensions)){setStorageError("error" in dimensions?dimensions.error:"Invalid grid.");return;}
    const next=makeBayGrid(draft,dimensions.rows,dimensions.columns);
    setDraft(next.layout);setRemovedAssignments(n=>n+next.removed);setStorageError("");
  };
  const refresh=()=>{setLayoutRequest(n=>n+1);if(layout.bays.length||draft){hasRequestedInventory.current=true;setRequest(n=>n+1);}};
  const save=async()=>{
    if(!draft||!saved||saving||readingLayout||conflict||!canEdit)return;
    if(!gridIsCurrent){setStorageError("Apply the selected rows and columns before saving.");return;}
    const next={columns:draft.columns,bays:draft.bays.map((b,index)=>({...b,label:"Bay "+(index+1)}))};
    const body=JSON.stringify({revision:draftRevision,layout:next});
    if(!fitsBayRequest(body)){setStorageError("This layout exceeds the server's 256 KiB request limit.");return;}
    const csrf=getCsrfFromCookie();
    if(!csrf){setStorageError("Owner session unavailable. Refresh access before saving.");return;}
    const abort=new AbortController();saveController.current=abort;setSaving(true);setStorageError("");
    try{
      const response=await callApi<PhysicalBayLayoutResponse>("/api/array/bays",{method:"PUT",headers:{"x-unraid-server-id":serverId,"x-csrf-token":csrf},body,signal:abort.signal});
      if(abort.signal.aborted)return;
      if(response.serverId!==serverId)throw Error("Active server changed.");
      setSaved(response);setDraft(null);setStorageError("");
    }catch(err){
      if(!abort.signal.aborted){setStorageError(err instanceof Error?err.message:"Unable to save bay layout.");setLayoutRequest(n=>n+1);}
    }finally{if(saveController.current===abort){saveController.current=null;if(!abort.signal.aborted)setSaving(false);}}
  };
  const useLatest=()=>{if(saved)editSaved(saved.layout,saved.revision);};
  const observed=observation?.inventory.devices??[];
  const assigned=new Set(layout.bays.flatMap(b=>b.serial?[b.serial]:[]));
  const unassigned=observed.filter(d=>!assigned.has(d.serial));
  const mapColumns=Math.min(layout.columns,Math.max(1,layout.bays.length));
  const seconds=observation?Math.max(0,Math.floor((now-observation.inventory.updatedAt)/1000)):null;
  const aged=seconds!==null&&now-observation!.inventory.updatedAt>10_000;
  const age=seconds===null?"":seconds<60?seconds+"s":seconds<3600?Math.floor(seconds/60)+"m":seconds<86400?Math.floor(seconds/3600)+"h":Math.floor(seconds/86400)+"d";
  const ageText=error?(observation?age+" ago":"Unavailable"):aged?age+" ago":loading&&!observation?"Loading…":"";
  const ageTitle=error?error+(observation?" Former inventory retained.":""):observation?"Refreshed "+new Date(observation.inventory.updatedAt).toLocaleString():"No inventory sample.";

  return <FrostedCard className="bay-map">
    <SectionHeader title="Physical drive bays" right={<div className="bay-actions">
      <small className="dashboard-card-age bay-age" data-state={error?"unavailable":aged?"aged":ageText?"unsampled":"fresh"} title={ageTitle} aria-label={error?ageTitle:ageText?"Refreshed "+ageText:undefined}>{ageText}</small>
      <button className="icon-button" aria-label="Refresh physical inventory" disabled={loading||saving} onClick={refresh}><RefreshCw size={16}/></button>
      <button className="icon-button" aria-label="Edit physical bays" disabled={!canEdit||!saved||saving} onClick={begin}><Settings size={17}/></button>
    </div>}/>
    {!saved&&!layoutError&&<small role="status">Loading saved physical bay layout…</small>}
    {layoutError&&<small role="alert">{layoutError}{saved?" · Showing last saved layout.":""}</small>}
    {saved&&!layout.bays.length&&<div className="row bay-empty"><small>No physical layout configured. Assign bays by disk serial, not logical disk number.</small><button disabled={!canEdit||saving} onClick={begin}>Configure bays</button></div>}
    {saved&&!canEdit&&<small>{checkingAccess?"Checking edit access…":"Owner access required to edit bays."}</small>}
    {layout.bays.length>0&&<>
      <div className="bay-map-scroll"><div className="bay-grid" style={{gridTemplateColumns:`repeat(${mapColumns}, minmax(8rem,1fr))`}}>
        {layout.bays.map((bay,index)=>{
          const disk=observed.find(d=>d.serial===bay.serial);
          return <article className="physical-bay" key={bay.id}>
            <header><HardDrive size={16}/><strong>Bay {index+1}</strong></header>
            {!bay.serial?<small>Unassigned bay</small>:disk&&observation?<DiskDetails disk={disk} observation={observation}/>:<><strong>{bay.serial}</strong><small>{observation?"Not detected":error?"Unavailable":"Awaiting inventory"}</small></>}
          </article>;
        })}
      </div></div>
      {unassigned.length>0&&<details className="bay-unmapped" open><summary>Unmapped physical disks ({unassigned.length})</summary><div className="bay-grid unmapped">{unassigned.map(d=><article key={d.serial} className="physical-bay">{observation&&<DiskDetails disk={d} observation={observation}/>}</article>)}</div></details>}
    </>}
    {draft&&<div className="bay-editor" role="dialog" aria-label="Edit physical bays">
      <div className="row"><h3>Edit physical drive bays</h3><button className="icon-button" aria-label="Close bay editor" disabled={saving} onClick={()=>setDraft(null)}><X size={17}/></button></div>
      <div className="bay-dimensions">
        <label>Rows <input type="number" min="1" step="1" disabled={saving} value={rows} onChange={e=>setRows(e.target.value)}/></label>
        <label>Columns <input type="number" min="1" step="1" disabled={saving} value={columns} onChange={e=>setColumns(e.target.value)}/></label>
        <button type="button" disabled={saving||!("rows" in dimensions)||gridIsCurrent} onClick={applyGrid}>Apply grid</button>
      </div>
      {removedAssignments>0&&<small role="status">{removedAssignments} removed assignment{removedAssignments===1?"":"s"} will be unmapped on save.</small>}
      {draft.bays.length>0&&<div className="bay-map-scroll"><div className="bay-grid bay-editor-grid" style={{gridTemplateColumns:`repeat(${Math.min(draft.columns,draft.bays.length)}, minmax(8rem,1fr))`}}>
        {draft.bays.map((bay,i)=><label className="physical-bay bay-editor-cell" key={bay.id}>
          <strong>Bay {i+1}</strong>
          <select aria-label={`Bay ${i+1} disk serial`} disabled={saving} value={bay.serial} onChange={e=>setDraft(old=>old&&({...old,bays:old.bays.map(b=>b.id===bay.id?{...b,serial:e.target.value}:b)}))}>
            <option value="">Unassigned bay</option>
            {bay.serial&&!observed.some(d=>d.serial===bay.serial)&&<option value={bay.serial}>{bay.serial} (not detected)</option>}
            {observed.filter(d=>d.serial===bay.serial||!draft.bays.some(b=>b.serial===d.serial)).map(d=><option key={d.serial} value={d.serial}>{d.model||d.path} · {d.serial}</option>)}
          </select>
        </label>)}
      </div></div>}
      {storageError&&<p role="alert">{storageError}</p>}
      {conflict&&<div className="row"><small role="alert">Another device changed the saved bay layout. Your draft is preserved; reload the latest layout to start editing that revision.</small><button disabled={saving} onClick={useLatest}>Discard draft and load saved layout</button></div>}
      <div className="actions"><button type="button" disabled={saving||!draft.bays.some(b=>b.serial)} onClick={()=>setDraft(old=>old&&({...old,bays:old.bays.map(b=>({...b,serial:""}))}))}>Clear assignments</button><button type="button" disabled={loading||saving} onClick={refresh}>Refresh disks</button><button type="button" disabled={saving} onClick={()=>setDraft(null)}>Cancel</button><button type="button" disabled={saving||readingLayout||conflict||!canEdit||!gridIsCurrent} onClick={()=>void save()}>{saving?"Saving…":"Save layout"}</button></div>
    </div>}
  </FrostedCard>;
}
