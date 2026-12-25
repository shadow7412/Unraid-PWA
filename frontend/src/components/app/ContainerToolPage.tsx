import {useEffect,useState} from "react";
import {callApi} from "../../api";
import type {DockerData,ServerRecord} from "../../types";
import {ContainerLogs} from "./ContainerLogs";
import {DirectTerminal} from "./DirectTerminal";
import {PwaUpdateControls} from "../PwaUpdate";

type Selection={server:ServerRecord;container:DockerData["containers"][number];canWrite:boolean};
export function ContainerToolPage() {
  const query=new URLSearchParams(location.search);
  const serverId=query.get("server"), containerId=query.get("container"), tool=query.get("tool");
  const shell=query.get("shell")==="bash"?"bash":query.get("shell")==="sh"?"sh":undefined;
  const [selected,setSelected]=useState<Selection|null>(null);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    if(!serverId||!containerId||!["console","logs"].includes(tool??"")){setFailed(true);return;}
    const controller=new AbortController();
    const options={signal:controller.signal,cache:"no-store",redirect:"error"} as const;
    void (async()=>{
      try {
        const status=await callApi<ServerRecord&{configured:boolean;canWrite:boolean}>("/api/servers/status?terminalCheck=1",options);
        if(!status.configured||status.id!==serverId)throw new Error("Server selection changed");
        const docker=await callApi<DockerData>("/api/docker?terminalCheck=1",options);
        const matches=docker.containers.filter(row=>row.id===containerId);
        if(docker.serverId!==serverId||matches.length!==1)throw new Error("Container selection changed");
        if(!controller.signal.aborted)setSelected({server:status,container:matches[0],canWrite:status.canWrite===true});
      } catch {if(!controller.signal.aborted)setFailed(true);}
    })();
    return ()=>controller.abort();
  },[serverId,containerId,tool]);
  useEffect(()=>{
    const viewport=window.visualViewport;
    if(!viewport)return;
    const update=()=>document.documentElement.style.setProperty("--terminal-viewport-height",viewport.height+"px");
    update();viewport.addEventListener("resize",update);
    return ()=>{viewport.removeEventListener("resize",update);document.documentElement.style.removeProperty("--terminal-viewport-height");};
  },[]);
  return <main className="app app-terminal theme-dark container-tool-page"><section className="panel">
    <header className="container-tool-header"><strong>{selected?.container.name??"Container"}</strong><a href="/">Dashboard</a></header>
    {tool!=="console"&&<PwaUpdateControls/>}
    {failed?<p role="alert">Container or session unavailable. Reopen its details from Docker.</p>:!selected?<p role="status">Checking container…</p>:
      tool==="console"?<DirectTerminal standalone initialShell={shell} server={selected.server} target={{type:"container",container:selected.container}} enabled={selected.canWrite}/>:
      <ContainerLogs standalone server={selected.server} containerId={selected.container.id} enabled/>}
  </section></main>;
}
