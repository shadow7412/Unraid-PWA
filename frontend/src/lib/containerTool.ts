import type {MouseEvent} from "react";

export type ContainerTool = "console" | "logs";
export type Shell = "sh" | "bash";
export function containerToolUrl(serverId:string, containerId:string, tool:ContainerTool, shell?:Shell):string {
  const params = new URLSearchParams({server:serverId,container:containerId,tool});
  if(shell)params.set("shell",shell);
  return "/container-tool?"+params;
}
export function ordinaryClick(event:MouseEvent<HTMLAnchorElement>):boolean {
  return event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey;
}
