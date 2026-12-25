import { ExternalLink, FileText } from "lucide-react";
import {useEffect,useRef,useState} from "react";
import {callApi,getCsrfFromCookie} from "../../api";
import {containerToolUrl,ordinaryClick} from "../../lib/containerTool";
import type {ServerRecord} from "../../types";

type LogData = {containerId:string;lines:{timestamp:string|null;message:string}[]};
export function ContainerLogs({server,containerId,enabled,standalone=false}:{server:ServerRecord|null;containerId:string;enabled:boolean;standalone?:boolean}) {
  const [open,setOpen]=useState(standalone);
  const [data,setData]=useState<LogData|null>(null);
  const [error,setError]=useState("");
  const [retry,setRetry]=useState(0);
  const output=useRef<HTMLPreElement>(null);
  const follow=useRef(true);
  const id=server?.id;
  useEffect(()=>{
    setData(null);setError("");
    if(!open||!enabled||!id)return;
    const controller=new AbortController();
    let timer:number;
    const refresh=async()=>{
      try {
        const result=await callApi<LogData>("/api/docker/"+encodeURIComponent(containerId)+"/logs",{
          headers:{"x-unraid-server-id":id,"x-csrf-token":getCsrfFromCookie()??""}, signal:controller.signal,cache:"no-store",redirect:"error",
        });
        if(result.containerId!==containerId||!Array.isArray(result.lines))throw new Error("Unexpected container logs");
        if(controller.signal.aborted)return;
        setData(result);setError("");
        // Poll the native recent window only while the pane is open.
        timer=window.setTimeout(refresh,2000);
      } catch {
        if(controller.signal.aborted)return;
        setData(null);
        setError("Logs unavailable. Check your session, server, and API support.");
      }
    };
    void refresh();
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[open,enabled,id,containerId,retry]);
  useEffect(()=>{if(follow.current&&output.current)output.current.scrollTop=output.current.scrollHeight;},[data]);
  const url=id?containerToolUrl(id,containerId,"logs"):undefined;
  return <section className={`native-terminal-handoff container-logs${standalone?" standalone-logs":""}`}>
    <h3><FileText size={18} aria-hidden="true"/>Container logs</h3>
    {!open ? (enabled&&url ?
      <a className="container-tool-button secondary" href={url} target="_blank" rel="noopener noreferrer"
        onClick={event=>{if(ordinaryClick(event)){event.preventDefault();setOpen(true);}}}>View logs</a> :
      <button disabled>View logs</button>) : <>
      <div className="container-tool-actions">
        {!standalone&&<button className="secondary" onClick={()=>setOpen(false)}>Close logs</button>}
        {!standalone&&url&&<a className="container-tool-button secondary" href={url} target="_blank" rel="noopener noreferrer"
          onClick={event=>{if(ordinaryClick(event))setOpen(false);}}><ExternalLink size={16}/>Pop out logs</a>}
        {error&&<button onClick={()=>setRetry(n=>n+1)}>Retry logs</button>}
      </div>
      {!enabled ? <small role="status">Unavailable offline.</small> : error ? <p role="alert">{error}</p> : !data ?
        <small role="status">Loading logs…</small> :
        <>
          <small>Recent 500 lines · updates every 2 seconds</small>
          <pre aria-label="Container log output" ref={output} className="container-log-output" tabIndex={0}
            onScroll={event=>{const el=event.currentTarget;follow.current=el.scrollHeight-el.clientHeight-el.scrollTop<24;}}>
            {data.lines.length?data.lines.map(line=>[line.timestamp,line.message].filter(Boolean).join(" ")).join("\n"):"No log output."}
          </pre>
        </>}
    </>}
  </section>;
}
