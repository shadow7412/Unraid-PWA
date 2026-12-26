import { CircleDot, CircleHelp, CirclePause, CircleX, RefreshCw } from "lucide-react";
import type { DockerData } from "../../types";

type ContainerState = Pick<DockerData["containers"][number],"stateLabel"|"status">;

function tileState(container:ContainerState){
  const native=(container.stateLabel??"").trim().toUpperCase();
  // Prefer the actual native state over the coarse running/stopped summary.
  // Older APIs may supply only that summary, so use it when no state is known.
  switch(native){
    case "RUNNING": return {label:"Running",tone:"running",Icon:CircleDot};
    case "EXITED": case "STOPPED": return {label:"Stopped",tone:"stopped",Icon:CircleX};
    case "PAUSED": return {label:"Paused",tone:"pending",Icon:CirclePause};
    case "RESTARTING": return {label:"Restarting",tone:"pending",Icon:RefreshCw};
    case "CREATED": return {label:"Created",tone:"pending",Icon:CircleDot};
    case "REMOVING": return {label:"Removing",tone:"pending",Icon:RefreshCw};
    case "DEAD": return {label:"Dead",tone:"stopped",Icon:CircleX};
    case "": case "UNKNOWN":
      if(container.status==="running")return {label:"Running",tone:"running",Icon:CircleDot};
      if(container.status==="stopped")return {label:"Stopped",tone:"stopped",Icon:CircleX};
  }
  return {label:"Unknown",tone:"unknown",Icon:CircleHelp};
}
export function dockerTileStateLabel(container:ContainerState,stale:boolean){
  const {label}=tileState(container);
  return stale?`Last known state: ${label}`:label;
}
export function DockerTileState({container,stale}:{container:ContainerState;stale:boolean}){
  const {Icon,tone}=tileState(container);
  const label=dockerTileStateLabel(container,stale);
  return <span className={`docker-tile-state ${tone}${stale?" stale":""}`} role="img" aria-label={label} title={label}>
    <Icon size={17} aria-hidden="true"/>
  </span>;
}
