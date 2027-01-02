import {useCallback,useEffect,useRef,useState} from "react";
import {Lock, Plus, ShieldCheck, X, LoaderCircle} from "lucide-react";
import {templateRequest,type TemplateData,type TemplateChange,type TemplateRow as Row} from "../../lib/dockerTemplate";
import {HostPathAutocomplete} from "./HostPathAutocomplete";
import "./DockerTemplateEditor.css";
type NewRow={id:number;type:"Port"|"Path";target:string;value:string;mode:string};
const key=(r:Row)=>r.type+":"+r.target+(r.type==="Port"?"/"+(r.mode||"tcp"):"");
const groups=[{title:"Ports",type:"Port"},{title:"Paths",type:"Path"},{title:"Environment",type:"Variable"},{title:"Labels",type:"Label"},{title:"Devices",type:"Device"}];
const port=(value:string)=>/^[0-9]+$/.test(value)&&Number(value)>=1&&Number(value)<=65535;
const path=(value:string)=>value.startsWith("/")&&!/[\x00-\x1f:]/.test(value);

export function DockerTemplateEditor({data,server,id,enabled,onClose,onSaved}:{data:TemplateData;server:string;id:string;enabled:boolean;onClose:()=>void;onSaved:()=>void}){
  const managed=data.action==="edit";
  const [advanced,setAdvanced]=useState(false);
  const [imageDraft,setImageDraft]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const saving=useRef(false);
  const [draft,setDraft]=useState<Record<string,string>>({});
  const [secretRows,setSecretRows]=useState<Record<string,boolean>>({});
  const [newRows,setNewRows]=useState<NewRow[]>([]);
  const [removed,setRemoved]=useState<string[]>([]);
  const [nextId,setNextId]=useState(1);
  const [conflicts,setConflicts]=useState<Record<string,string[]>>({});
  const source=data.view;
  const live=source.rows.filter(r=>!removed.includes(key(r)));
  const changes=live.filter(r=>Object.prototype.hasOwnProperty.call(draft,key(r))&&(r.masked||draft[key(r)]!==r.value));
  const repository=imageDraft??source.repository??"";
  const imageChanged=repository!==source.repository;
  const validImage=/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/.test(repository);
  const dirty=changes.length>0||imageChanged||removed.length>0||newRows.length>0;
  const invalidExisting=live.some(r=>Object.prototype.hasOwnProperty.call(draft,key(r))&&((r.type==="Port"&&!port(draft[key(r)]))||(r.type==="Path"&&!path(draft[key(r)]))));
  const targets=[...live.map(key),...newRows.map(r=>r.type+":"+(r.type==="Port"?String(Number(r.target))+"/"+r.mode:r.target))];
  const newTargets=targets.slice(live.length);const duplicate=newTargets.some(t=>targets.filter(x=>x===t).length>1);
  const invalidNew=newRows.some(r=>r.type==="Port"?!(port(r.target)&&port(r.value)):!(path(r.target)&&path(r.value)));
  const bindings=[...live.filter(r=>r.type==="Port").map(r=>({port:Number(draft[key(r)]??r.value),protocol:r.mode,isNew:false})),...newRows.filter(r=>r.type==="Port").map(r=>({port:Number(r.value),protocol:r.mode,isNew:true}))];
  const localCollision=bindings.some((a,i)=>bindings.some((b,j)=>i!==j&&(a.isNew||b.isNew)&&a.port===b.port&&a.protocol===b.protocol));
  useEffect(()=>{setConflicts({});setError(null)},[draft,newRows,removed,imageDraft]);
  const canSave=enabled&&!busy&&!data.warnings.length&&validImage&&!invalidExisting&&!invalidNew&&!duplicate&&!localCollision&&(!managed||dirty);
  const suggest=useCallback(async(value:string,signal:AbortSignal)=>{const result=await templateRequest<string[]>(server,id,{action:"directories",value},signal);return result.ok&&Array.isArray(result.result)?result.result:[];},[server,id]);
  async function save(){
    if(!canSave||saving.current)return;
    const patch:TemplateChange[]=[];
    if(imageChanged)patch.push({kind:"repository",value:repository});
    for(const r of changes)patch.push({kind:"set",type:r.type,target:r.target,value:draft[key(r)],...(r.type==="Port"?{mode:r.mode||"tcp"}:{})});
    for(const r of source.rows.filter(r=>removed.includes(key(r))))patch.push({kind:"remove",type:r.type,target:r.target,...(r.type==="Port"?{mode:r.mode||"tcp"}:{})});
    for(const r of newRows)patch.push({kind:"add",type:r.type,target:r.type==="Port"?String(Number(r.target)):r.target,value:r.value,mode:r.mode,name:r.type==="Port"?"Port "+r.target:r.target});
    saving.current=true;setBusy(true);setError(null);setConflicts({});
    const result=await templateRequest<{status:string;containerId:string}>(server,id,{action:"save",revision:data.revision,templateRevision:data.templateRevision,changes:patch});
    saving.current=false;setBusy(false);
    if(result.ok){onSaved();return;}
    setError(result.error);setConflicts(result.conflicts??{});
  }
  function conflictMessage(id:string){return conflicts[id]?.length?<small className="editor-conflict" role="alert">Port already used by {conflicts[id].join(", ")}</small>:null}
  function close(){if(!busy)onClose()}
  function add(type:"Port"|"Path"){setNewRows(p=>[...p,{id:nextId,type,target:"",value:"",mode:type==="Port"?"tcp":"rw"}]);setNextId(i=>i+1);setError(null)}
  function updateRow(id:number,field:"target"|"value"|"mode",value:string){setNewRows(p=>p.map(r=>r.id===id?{...r,[field]:value}:r));setError(null)}
  function field(r:Row){
    const id=key(r);
    const change=(v:string)=>{setDraft(prev=>({...prev,[id]:v}));setError(null)};
    const value=draft[id]??r.value??"";
    const removable=(r.type==="Port"||r.type==="Path")&&r.editable;
    if(removed.includes(id))return <div className="editor-row editor-removed" key={id}><strong>{r.name} · Removed</strong><button className="editor-secondary" onClick={()=>{setRemoved(x=>x.filter(y=>y!==id));setError(null)}}>Undo</button></div>;
    return <div className={"editor-row"+(conflicts[id]?" editor-conflicting-row":"")} key={id}>
      <div className="editor-label"><strong>{r.name}{r.required&&<span className="required"> *</span>}</strong><small>{r.name!==r.target?r.target:""}{r.mode?(r.name!==r.target?" · ":"")+r.mode:""}</small></div>
      <div className="editor-field-value">{r.masked&&!secretRows[id]?<div className="editor-secret"><span><Lock size={13}/> Stored value</span><button type="button" className="editor-secondary" disabled={!r.editable} onClick={()=>setSecretRows(x=>({...x,[id]:true}))}>Replace</button></div>:
        r.type==="Path"?<HostPathAutocomplete label={r.name} value={value} disabled={!r.editable||busy} onChange={change} suggest={suggest}/>:<input aria-label={r.name} autoComplete="new-password" type={r.masked?"password":"text"} value={value} disabled={!r.editable} placeholder={r.masked?"New value":""} onChange={e=>change(e.target.value)}/>}
      {removable&&<button type="button" className="editor-remove" aria-label={"Remove "+r.name} title="Remove" onClick={()=>{setRemoved(x=>[...x,id]);setError(null)}}><X size={16}/></button>}</div>
      {conflictMessage(id)}<div className="editor-row-extra">{r.masked&&secretRows[id]&&<button type="button" className="editor-text" onClick={()=>{setDraft(prev=>{const next={...prev};delete next[id];return next;});setSecretRows(x=>({...x,[id]:false}));setError(null)}}>Keep stored value</button>}{!r.editable&&<small>Preserved</small>}</div>
    </div>
  }
  function newField(r:NewRow){
    const isPort=r.type==="Port";
    const n=r.id;
    return <div className={"editor-new-row"+(conflicts["Port:"+String(Number(r.target))+"/"+r.mode]?" editor-conflicting-row":"")} key={n}><div className="editor-new-row-main">
      <div className="editor-new-fields">
        <label><small>{isPort?"Container port":"Container path"}</small><input aria-label={r.type+" "+n+" target"} inputMode={isPort?"numeric":"text"} list={isPort?undefined:"editor-container-path-suggestions"} value={r.target} onChange={e=>updateRow(n,"target",e.target.value)} placeholder={isPort?"8080":"/data"}/></label>
        <label><small>{isPort?"Host port":"Host path"}</small>{isPort?<input aria-label={r.type+" "+n+" value"} inputMode="numeric" value={r.value} onChange={e=>updateRow(n,"value",e.target.value)} placeholder="8080"/>:<HostPathAutocomplete label={r.type+" "+n+" value"} value={r.value} onChange={v=>updateRow(n,"value",v)} suggest={suggest} placeholder="/mnt/user/data"/>}</label>
        <label><small>{isPort?"Protocol":"Access"}</small><select aria-label={r.type+" "+n+" mode"} value={r.mode} onChange={e=>updateRow(n,"mode",e.target.value)}>{isPort?<><option value="tcp">TCP</option><option value="udp">UDP</option></>:<><option value="rw">RW</option><option value="ro">RO</option></>}</select></label>
      </div>{conflictMessage("Port:"+String(Number(r.target))+"/"+r.mode)}</div><button className="editor-remove" aria-label={"Remove new "+r.type.toLowerCase()+" "+n} title="Remove" onClick={()=>{setNewRows(p=>p.filter(x=>x.id!==n));setError(null)}}><X size={16}/></button>
    </div>
  }
  return <div className="dialog-backdrop editor-backdrop"><section role="dialog" aria-modal="true" aria-label="Edit container" className="dialog dialog--closable editor-dialog" aria-busy={busy}>
      <button className="dialog-close-icon" aria-label="Close editor" disabled={busy} onClick={close}><X size={16}/></button>
      <header className="dialog-header editor-header"><small className="editor-badge">{managed?"DockerMan template":"New template · draft"}</small><h3>Edit · {source.name}</h3><label className="editor-advanced-switch"><input aria-label="Advanced view" type="checkbox" role="switch" checked={advanced} onChange={e=>setAdvanced(e.target.checked)}/><span>Advanced view</span></label></header>
      <fieldset className="editor-fields" disabled={busy||!enabled}>
      <datalist id="editor-container-path-suggestions">{(data.targetSuggestions??[]).filter(p=>!live.some(r=>r.type==="Path"&&r.target===p)).map(p=><option key={p} value={p}/>)}</datalist>
      {!managed&&<div className="editor-info editor-adopt-note"><ShieldCheck size={18}/><div><strong>Prefilled from current configuration</strong><p>Cancel keeps the existing container unchanged.</p></div></div>}
      <div className="editor-basics"><div><label htmlFor="image-repository"><small>Image</small></label><input id="image-repository" value={repository} aria-invalid={!validImage} onChange={e=>{setImageDraft(e.target.value);setError(null)}}/>{!validImage&&<small className="editor-warning">Enter an image reference without spaces.</small>}</div><div><small>Network</small><strong>{source.network}</strong></div></div>
      {groups.map(g=>{const entries=source.rows.filter(r=>r.type===g.type&&!r.advanced);const added=newRows.filter(r=>r.type===g.type);const addable=g.type==="Port"||g.type==="Path";if(!entries.length&&!addable)return null;return <section className="editor-section" key={g.type}><div className="editor-section-heading"><h4>{g.title}</h4>{addable&&<button className="editor-add" onClick={()=>add(g.type as "Port"|"Path")}><Plus size={14}/> Add {g.type.toLowerCase()}</button>}</div>{entries.map(field)}{added.map(newField)}</section>})}
      {advanced&&<div className="editor-advanced-content">{groups.map(g=>{const entries=source.rows.filter(r=>r.type===g.type&&r.advanced);return entries.length?<section className="editor-section" key={g.type}><h4>{g.title}</h4>{entries.map(field)}</section>:null})}<small>{managed?"Existing extra parameters, unknown template fields and unedited devices are preserved.":"Unsupported existing runtime settings must be resolved before adoption."}</small></div>}
      {(duplicate||localCollision||invalidExisting||invalidNew)&&<p role="alert" className="editor-warning">Enter valid ports (1–65535) and absolute paths. Configuration targets and published port/protocol bindings must be unique.</p>}
      </fieldset>
      {data.warnings.length>0&&<div role="alert" className="editor-confirm-info"><strong>Resolve these settings in native Unraid before adopting:</strong><ul>{data.warnings.map(w=><li key={w}>{w}</li>)}</ul></div>}
      {error&&<p role="alert" className="editor-warning">{error}</p>}
      <footer className="editor-actions editor-save-footer"><p className="editor-save-note">Save recreates the container; its writable layer is replaced, mounted data is kept.{imageChanged&&" A changed image may need to be pulled."}</p><button className="editor-secondary" disabled={busy} onClick={close}>Cancel</button><button disabled={!canSave} onClick={save}>{busy&&<LoaderCircle size={16} className="docker-action-spinner"/>}{busy?"Saving…":"Save"}</button></footer>
    </section></div>
}
