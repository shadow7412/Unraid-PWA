import {useEffect,useState} from "react";
import {LoaderCircle} from "lucide-react";
import {templateRequest} from "../../lib/dockerTemplate";

type FolderData={revision:string;folders:{id:string;name:string}[];folderId:string|null;noFolderAllowed?:boolean;reason?:string};

export function DockerFolderSelector({server,id,disabled,onSaved}:{server:string;id:string;disabled:boolean;onSaved:()=>void}){
  const [data,setData]=useState<FolderData|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [reload,setReload]=useState(0);
  const [available,setAvailable]=useState(false);
  const [creating,setCreating]=useState(false);
  const [name,setName]=useState("");
  useEffect(()=>{
    const abort=new AbortController();
    setBusy(true);
    void templateRequest<FolderData>(server,id,{action:"folder-load"},abort.signal).then(result=>{
      if(abort.signal.aborted)return;
      if(result.ok){setData(result.result);setAvailable(true);}
      else {setData(null);if(reload>0)setError(previous=>previous??result.error);}
      setBusy(false);
    });
    return()=>abort.abort();
  },[server,id,reload]);

  async function save(folderId:string|null){
    if(!data||busy||disabled||folderId===data.folderId)return;
    if(folderId===null?data.noFolderAllowed!==true:!data.folders.some(folder=>folder.id===folderId))return;
    await write({action:"folder-save",folderId});
  }
  async function create(){
    if(!name.trim()||!creating)return;
    await write({action:"folder-create",name:name.trim()});
  }
  async function write(input:Record<string,unknown>){
    if(!data||busy||disabled)return;
    setBusy(true);setError(null);
    const result=await templateRequest<FolderData>(server,id,{...input,revision:data.revision});
    if(result.ok){setData(result.result);setBusy(false);setCreating(false);setName("");onSaved();}
    else {
      setError(result.error);
      if(result.status===409){setData(null);setReload(previous=>previous+1);}
      else setBusy(false);
    }
  }
  if(!available)return null;
  // Keep the special choice separate even if a native folder uses this ID.
  let createOption="__new_folder__";
  while(data?.folders.some(folder=>folder.id===createOption)||data?.folderId===createOption)createOption+="_";
  return <div className="docker-folder-selector">
    <label>
      <span>Folder</span>
      <select aria-label="Folder" value={data?.folderId??""} disabled={disabled||busy||!data||creating} aria-busy={busy}
        onChange={event=>{
          if(event.target.value===createOption){setCreating(true);setError(null);return;}
          void save(event.target.value||null);
        }}>
        {(!data||data.folderId===null||data.noFolderAllowed===true)&&<option value="" disabled={data?.noFolderAllowed!==true}>{!data?"Folder unavailable":"No folder"}</option>}
        {data?.folderId&&!data.folders.some(folder=>folder.id===data.folderId)&&<option value={data.folderId} disabled>Current folder unavailable</option>}
        {data?.folders.map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}
        {data&&<option value={createOption}>New Folder…</option>}
      </select>
      {busy&&<LoaderCircle size={16} className="docker-action-spinner" aria-label="Updating folder"/>}
    </label>
    {creating&&<form className="docker-folder-create" onSubmit={event=>{event.preventDefault();void create();}}>
      <input autoFocus aria-label="New folder name" placeholder="Folder name" value={name} disabled={busy||disabled}
        onChange={event=>setName(event.target.value)}/>
      <div className="docker-folder-create-buttons">
        <button type="button" disabled={busy} onClick={()=>{setCreating(false);setName("");setError(null);}}>Cancel</button>
        <button type="submit" disabled={disabled||busy||!data||!name.trim()}>Create</button>
      </div>
    </form>}
    {data?.reason&&<small>{data.reason}</small>}
    {error&&<small role="alert">{error} {!data&&!busy&&<button type="button" onClick={()=>setReload(previous=>previous+1)}>Reload folder</button>}</small>}
  </div>;
}
