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
    setBusy(true);setError(null);
    const result=await templateRequest<FolderData>(server,id,{action:"folder-save",revision:data.revision,folderId});
    if(result.ok){setData(result.result);setBusy(false);onSaved();}
    else {
      setError(result.error);
      if(result.status===409){setData(null);setReload(previous=>previous+1);}
      else setBusy(false);
    }
  }
  if(!available)return null;
  return <div className="docker-folder-selector">
    <label>
      <span>Folder</span>
      <select aria-label="Folder" value={data?.folderId??""} disabled={disabled||busy||!data} aria-busy={busy}
        onChange={event=>{void save(event.target.value||null);}}>
        {(!data||data.folderId===null||data.noFolderAllowed===true)&&<option value="" disabled={data?.noFolderAllowed!==true}>{!data?"Folder unavailable":"No folder"}</option>}
        {data?.folderId&&!data.folders.some(folder=>folder.id===data.folderId)&&<option value={data.folderId} disabled>Current folder unavailable</option>}
        {data?.folders.map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}
      </select>
      {busy&&<LoaderCircle size={16} className="docker-action-spinner" aria-label="Updating folder"/>}
    </label>
    {data?.reason&&<small>{data.reason}</small>}
    {error&&<small role="alert">{error} {!data&&!busy&&<button type="button" onClick={()=>setReload(previous=>previous+1)}>Reload folder</button>}</small>}
  </div>;
}
