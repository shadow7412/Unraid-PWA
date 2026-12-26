import {useEffect,useState} from "react";
import { ArrowDownToLine, LayoutGrid, LoaderCircle, Network, Pencil, X } from "lucide-react";
import { dockerIconProxyUrl, resolveDockerWebUiUrl } from "../../lib/ui";
import type { DockerAction, DockerData, ServerRecord } from "../../types";
import { DockerLogo } from "../DockerLogo";
import { IconRow } from "../IconRow";
import { StatusPill } from "../StatusPill";
import { dockerUpdateLabel } from "./DockerUpdateStatus";
import { ContainerLogs } from "./ContainerLogs";
import { DirectTerminal } from "./DirectTerminal";
import { UrlValue } from "./UrlValue";
import {DockerFolderSelector} from "./DockerFolderSelector";
import {DockerTemplateEditor} from "./DockerTemplateEditor";
import {containerDigest} from "../../lib/directTerminal";
import {templateRequest,type TemplateData} from "../../lib/dockerTemplate";

type DockerContainer = DockerData["containers"][number];

type DockerDetailsDialogProps = {
  container: DockerContainer;
  activeServerBaseUrl: string | undefined;
  canWriteControls: boolean;
  actionBusy:boolean;
  pendingAction:DockerAction|"delete"|"update"|null;
  onRequestUpdate:(template:TemplateData)=>Promise<boolean>;
  canDelete:boolean;
  onRequestDelete:()=>void;
  nativeServer: ServerRecord | null;
  nativeConsoleEnabled: boolean;
  nativeEditorEnabled:boolean;
  consoleVisible: boolean;
  logsEnabled:boolean;
  onClose: () => void;
  onRequestAction: (action: DockerAction) => void;
  onTemplateSaved:()=>void;
  onFolderSaved:()=>void;
};

export function DockerDetailsDialog({
  container,
  activeServerBaseUrl,
  canWriteControls,actionBusy,pendingAction,canDelete,onRequestDelete,onRequestUpdate,
  nativeServer,
  nativeConsoleEnabled,nativeEditorEnabled,
  consoleVisible,
  logsEnabled,
  onClose,
  onRequestAction,onTemplateSaved,onFolderSaved,
}: DockerDetailsDialogProps) {
  const [template,setTemplate]=useState<TemplateData|null>(null);
  const [editorOpen,setEditorOpen]=useState(false);
  const [templateReason,setTemplateReason]=useState<string|null>(null);
  const [templateRefresh,setTemplateRefresh]=useState(0);
  const id=containerDigest(container.id),server=nativeServer?.id;
  const editorEnabled=!!id&&!!server&&nativeEditorEnabled&&canWriteControls;
  const editorIdentity=server+":"+id;
  const folderEnabled=editorEnabled&&!container.composeProject;
  useEffect(()=>{
    setTemplate(null);setTemplateReason(null);setEditorOpen(false);
  },[editorIdentity]);
  useEffect(()=>{
    if(!nativeEditorEnabled||!server||!id)return;
    const abort=new AbortController();
    void templateRequest<TemplateData>(server,id,{action:"load"},abort.signal).then(result=>{
      if(abort.signal.aborted)return;
      if(result.ok){setTemplate(result.result);setTemplateReason(null);}
      else if(result.error!=="Editor unavailable")setTemplateReason(result.error);
    });
    return()=>abort.abort();
  },[server,id,nativeEditorEnabled,templateRefresh]);
  const resolvedWebUi = resolveDockerWebUiUrl(container.endpoint, activeServerBaseUrl);
  const state=(container.stateLabel??"").trim().toLowerCase();
  const running=container.status==="running"&&state==="running";
  const stopped=container.status==="stopped"&&(state==="exited"||state==="stopped");
  const actions:DockerAction[]=running?["stop","restart"]:stopped?["start"]:[];
  if(pendingAction&&pendingAction!=="delete"&&pendingAction!=="update"&&!actions.includes(pendingAction))actions.push(pendingAction);
  const imageDisplay=container.image.replace(/sha256:([\da-f]{12})[\da-f]{52}/gi,"sha256:$1…");
  const updateLabel=dockerUpdateLabel(container.updateStatus);
  const canUpdate=editorEnabled&&!container.composeProject&&container.updateStatus==="UPDATE_AVAILABLE"&&template?.action==="edit"&&
    template.canUpdate===true&&!!template.templateRevision&&template.view.name===container.name&&template.view.repository===container.image;
  async function update(){
    if(!canUpdate||actionBusy||!template)return;
    const ok=await onRequestUpdate(template);
    if(!ok){setTemplate(null);setTemplateRefresh(n=>n+1);}
  }

  if(editorOpen&&template&&server&&id)return <DockerTemplateEditor data={template} server={server} id={id} enabled={editorEnabled&&!actionBusy} onClose={()=>setEditorOpen(false)} onSaved={onTemplateSaved}/>;
  return (
    <div
      className="dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Docker details"
      onClick={onClose}
    >
      <div className="dialog settings-dialog docker-dialog dialog--closable" onClick={(event) => event.stopPropagation()}>
        <button
          className="dialog-close-icon"
          type="button"
          onClick={onClose}
          aria-label="Close docker details dialog"
          title="Close"
        >
          <X size={16} />
        </button>
        <div className="row docker-dialog-header dialog-header--split">
          <div className="docker-title dialog-header-main">
            <DockerLogo
              name={container.name}
              iconUrl={container.iconUrl}
              fallbackIconUrl={dockerIconProxyUrl(container.id,nativeServer?.id)}
            />
            <div className="docker-dialog-title">
              <h3>{container.name}</h3>
              <small className="docker-dialog-image dialog-meta" title={container.image}>{imageDisplay}</small>
            </div>
          </div>
          <div className="docker-card-actions">
            <StatusPill status={container.status} />
          </div>
        </div>

        <div className="docker-detail-grid">
          <div className="docker-detail-item">
            <small>State</small>
            <strong>{container.stateLabel}</strong>
          </div>
          <div className="docker-detail-item">
            <small>Auto start</small>
            <label className="docker-autostart-detail">
              <input type="checkbox" aria-label="Autostart" checked={container.autoStart === true} disabled />
              <strong>{container.autoStart === true ? "On" : container.autoStart === false ? "Off" : "Unknown"}</strong>
            </label>
            <small>Change in native Unraid. The API currently replaces the entire autostart configuration.</small>
          </div>
          <div className="docker-detail-item">
            <small>Created</small>
            <strong>{container.createdAt}</strong>
          </div>
          <div className="docker-detail-item">
            <small>Network</small>
            <strong>{container.network}</strong>
          </div>
        </div>

        <IconRow label="Ports" value={container.ports} icon={LayoutGrid} />
        <div className="icon-row">
          <div className="icon-row-left">
            <Network size={15} className="row-icon" />
            <small>Web UI</small>
          </div>
          {resolvedWebUi ? (
            <a className="url-link" href={resolvedWebUi} target="_blank" rel="noreferrer">
              {resolvedWebUi}
            </a>
          ) : (
            <UrlValue value={container.endpoint} />
          )}
        </div>

        {updateLabel&&<IconRow label="Image update" value={updateLabel}/>}
        {(canUpdate||pendingAction==="update")&&<div className="docker-image-update-action">
          <button type="button" disabled={!canUpdate||actionBusy} aria-busy={pendingAction==="update"} onClick={()=>void update()}>
            {pendingAction==="update"?<LoaderCircle size={16} className="docker-action-spinner" aria-hidden="true"/>:<ArrowDownToLine size={15} aria-hidden="true"/>}Update
          </button>
          <small>Pulls the configured image and recreates the container with its current settings.</small>
        </div>}
        {actions.length>0?<div className="actions">
          {actions.map(action=><button key={action} disabled={!canWriteControls||actionBusy} aria-busy={pendingAction===action}
            onClick={()=>onRequestAction(action)}>{pendingAction===action&&<LoaderCircle size={16} className="docker-action-spinner" aria-hidden="true"/>}
            {action[0].toUpperCase()+action.slice(1)}</button>)}
        </div>:<small>Container actions unavailable for this state.</small>}
        {actions.length>0&&!canWriteControls && <small>Container controls unavailable.</small>}
        {editorEnabled&&template&&<div className="actions"><button type="button" disabled={actionBusy} onClick={()=>setEditorOpen(true)}><Pencil size={15}/>{template.action==="adopt"?"Adopt":"Edit"}</button></div>}
        {editorEnabled&&templateReason&&<small>{templateReason}</small>}
        {(folderEnabled||canDelete||pendingAction==="delete")&&<div className="docker-delete-action docker-folder-actions">
          {folderEnabled&&server&&id&&<DockerFolderSelector key={editorIdentity} server={server} id={id} disabled={actionBusy} onSaved={onFolderSaved}/>}
          {(canDelete||pendingAction==="delete")&&
          <button className="danger-button" type="button" disabled={actionBusy||!canDelete} aria-busy={pendingAction==="delete"} onClick={onRequestDelete}>
            {pendingAction==="delete"&&<LoaderCircle size={16} className="docker-action-spinner" aria-hidden="true"/>}Delete
          </button>}
        </div>}
        <ContainerLogs server={nativeServer} containerId={container.id} enabled={logsEnabled}/>
        {consoleVisible&&<DirectTerminal server={nativeServer} target={{type:"container",container}} enabled={nativeConsoleEnabled} />}
      </div>
    </div>
  );
}
