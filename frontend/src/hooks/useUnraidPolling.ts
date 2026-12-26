import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { callApi,getCsrfFromCookie } from "../api";
import { connectTelemetry } from "./telemetryConnection";
import { mergeOverviewSnapshot } from "../lib/overviewSnapshot";
import type { ArrayData, DockerData, Overview, OverviewSnapshot, ServerRecord, SharesData, Tab, VmsData } from "../types";

export type DataState = "loading" | "ready" | "unavailable";
type Setter<T> = Dispatch<SetStateAction<T>>;
type ServerStatus = {configured:boolean;id?:string;baseUrl?:string;name?:string;accentColor?:string;trustSelfSigned?:boolean;scopes?:string[];canWrite?:boolean};
type ServerList = {activeServerId:string|null;servers:ServerRecord[]};
type Input = {
  tab:Tab;activeServerId:string|null;profileKey:string|null;setupDone:boolean;offline:boolean;updateIntervalMs:number;reloadNonce:number;coresExpanded:boolean;
  setSetupDone:Setter<boolean>;setConfigurationKnown:Setter<boolean>;setOffline:Setter<boolean>;
  setDataState:Setter<DataState>;setDataProfileKey:Setter<string|null>;
  setScopeInfo:Setter<string[]>;setCanWriteFromServer:Setter<boolean>;setServerUrl:Setter<string>;setServerName:Setter<string>;
  setTrustSelfSigned:Setter<boolean>;setServers:Setter<ServerRecord[]>;setActiveServerId:Setter<string|null>;
  setThemeMode:Setter<"dark"|"light">;setAccentColor:Setter<string>;
  setOverview:Setter<Overview|null>;setArrayData:Setter<ArrayData|null>;setSharesData:Setter<SharesData|null>;
  setDocker:Setter<DockerData|null>;setVmsData:Setter<VmsData|null>;
};

// Config endpoints are local to the BFF. Data endpoints call the native API.
const CONFIG_REFRESH_MS=30000;
const DATA_TIMEOUT_MS=17000; // slightly longer than the BFF's 15s upstream timeout
const MAX_BACKOFF_MS=60000;
const hidden=()=>document.visibilityState==="hidden";

// Retain the time of the last real sample, but do not claim it is live
// when the dashboard snapshot itself cannot be reached.
function markStale(overview: Overview | null): Overview | null {
  if (!overview?.sections) return {sections:{}};
  return {...overview, sections:Object.fromEntries(
    Object.entries(overview.sections).map(([key,section]) => [
      key,{...section,state:section.updatedAt===null?"unavailable":"stale"},
    ]),
  )};
}

// The BFF configuration and each active native data view have independent
// lifecycles. A failing native API must not toggle authentication or nav state.
export function useUnraidPolling(input:Input):void {
  const knownScope=useRef<string|null>(null);
  const telemetrySession=useRef<string|null>(null);
  useEffect(()=>{
    let stopped=false;let timer:number;let controller:AbortController|null=null;let restartPending=false;
    async function refresh(){
      if(stopped||controller)return;
      const request=new AbortController();controller=request;
      try {
        const csrf=getCsrfFromCookie(),session=telemetrySession.current;
        const status=await callApi<ServerStatus>("/api/servers/status",{signal:request.signal,cache:"no-store",
          headers:session&&csrf?{"x-unraid-telemetry-session":session,"x-csrf-token":csrf}:undefined});
        if(stopped||request.signal.aborted)return;
        input.setConfigurationKnown(true);input.setOffline(false);input.setSetupDone(status.configured);
        input.setCanWriteFromServer(status.configured&&status.canWrite===true);input.setScopeInfo(status.scopes??[]);
        if(!status.configured){input.setActiveServerId(null);return;}
        if(status.name)input.setServerName(status.name);
        if(status.baseUrl)input.setServerUrl(status.baseUrl);
        if(status.accentColor)input.setAccentColor(status.accentColor);
        if(typeof status.trustSelfSigned==="boolean")input.setTrustSelfSigned(status.trustSelfSigned);
        if(status.id)input.setActiveServerId(status.id);
        // Local settings enrich the shell independently of native telemetry.
        const [list,settings]=await Promise.allSettled([
          callApi<ServerList>("/api/servers",{signal:request.signal,cache:"no-store"}),
          callApi<{themeMode:"dark"|"light";accentColor:string}>("/api/settings/app",{signal:request.signal,cache:"no-store"}),
        ]);
        if(stopped||request.signal.aborted)return;
        if(list.status==="fulfilled"){
          // A concurrent activation must be resolved with a new status check.
          if(status.id&&list.value.activeServerId!==status.id)return;
          input.setServers(list.value.servers);input.setActiveServerId(list.value.activeServerId);
        }
        if(settings.status==="fulfilled"){
          input.setThemeMode(settings.value.themeMode);
          const accent=list.status==="fulfilled"?list.value.servers.find(s=>s.id===list.value.activeServerId)?.accentColor:status.accentColor;
          input.setAccentColor(accent??settings.value.accentColor);
        }
      }catch{if(!stopped&&!request.signal.aborted)input.setOffline(true);}
      finally{
        controller=null;
        if(!stopped){
          if(restartPending){restartPending=false;void refresh();}
          else timer=window.setTimeout(refresh,CONFIG_REFRESH_MS);
        }
      }
    }
    function onOnline(){
      window.clearTimeout(timer);
      // Do not let a probe from the previous network state postpone recovery
      // for the entire configuration refresh interval.
      if(controller){restartPending=true;controller.abort();return;}
      void refresh();
    }
    function onOffline(){restartPending=false;input.setOffline(true);controller?.abort();}
    function onVisibility(){if(!hidden()){window.clearTimeout(timer);if(controller){restartPending=true;return;}void refresh();}}
    window.addEventListener("online",onOnline);window.addEventListener("offline",onOffline);document.addEventListener("visibilitychange",onVisibility);
    void refresh();
    return()=>{stopped=true;controller?.abort();window.clearTimeout(timer);window.removeEventListener("online",onOnline);window.removeEventListener("offline",onOffline);document.removeEventListener("visibilitychange",onVisibility);};
  },[input.reloadNonce,input.setConfigurationKnown,input.setOffline,input.setSetupDone,input.setScopeInfo,input.setCanWriteFromServer,
    input.setServerUrl,input.setServerName,input.setTrustSelfSigned,input.setServers,input.setActiveServerId,input.setThemeMode,input.setAccentColor]);

  useEffect(()=>{
    const {activeServerId:serverId,profileKey,tab}=input;
    if(knownScope.current!==profileKey){
      knownScope.current=profileKey;
      input.setOverview(null);input.setArrayData(null);input.setSharesData(null);input.setDocker(null);input.setVmsData(null);
      input.setDataProfileKey(profileKey);
    }
    if(input.offline&&tab==="overview")input.setOverview(markStale);
    if(input.offline&&tab==="docker")input.setDocker(previous=>previous?{...previous,inventoryStale:true}:null);
    if(!serverId||!input.setupDone||input.offline||tab==="terminal")return;
    let stopped=false;let timer:number;let retryTimer:number;let running=false;let controller:AbortController|null=null;let failures=0;
    let refreshing=false;let streamAbort:AbortController|null=null;let streamReady=false;let fallback=false;
    input.setDataState("loading");
    const valid=()=>!stopped&&knownScope.current===profileKey;
    function unavailable(){
      refreshing=false;failures++;input.setDataState("unavailable");
      if(tab==="overview")input.setOverview(markStale);
      if(tab==="docker")input.setDocker(previous=>previous?{...previous,inventoryStale:true}:null);
    }
    function consume(raw:unknown){
      if(!raw||typeof raw!=="object")throw Error("Invalid telemetry snapshot");
      if(tab==="overview"){
        const snapshot=raw as OverviewSnapshot;
        if(typeof snapshot.refreshing!=="boolean"||!snapshot.sections||typeof snapshot.sections!=="object"||Array.isArray(snapshot.sections)||
          Object.values(snapshot.sections).some(section=>!section||typeof section!=="object"||
            !["loading","ready","stale","unavailable"].includes(section.state)||
            (section.updatedAt!==null&&(typeof section.updatedAt!=="number"||!Number.isFinite(section.updatedAt))))||
          (snapshot.overview!==null&&(!snapshot.overview||typeof snapshot.overview!=="object"||Array.isArray(snapshot.overview))))
          throw Error("Invalid dashboard snapshot");
        refreshing=snapshot.refreshing;
        input.setOverview(previous=>mergeOverviewSnapshot(previous,snapshot));
        if(snapshot.overview&&Object.values(snapshot.sections).some(section=>section.updatedAt!==null)){input.setDataState("ready");failures=0;}
        else if(snapshot.refreshing){input.setDataState("loading");failures=0;}
        else{input.setDataState("unavailable");failures++;}
        return;
      }
      if(tab==="docker"){
        const value=raw as DockerData|{docker:DockerData|null;refreshing:boolean;updatedAt:number|null;stale:boolean;organizerRefreshing:boolean};
        if("docker" in value){
          if(typeof value.refreshing!=="boolean"||typeof value.stale!=="boolean"||typeof value.organizerRefreshing!=="boolean")throw Error("Invalid Docker snapshot");
          refreshing=value.refreshing;
          if(value.docker){
            if(value.docker.serverId!==serverId)throw Error("Active server changed");
            input.setDocker({...value.docker,organizerRefreshing:value.organizerRefreshing,inventoryStale:value.stale});
            input.setDataState(value.stale?"unavailable":"ready");failures=value.stale?failures+1:0;
          }else if(value.refreshing){input.setDataState("loading");failures=0;}
          else{input.setDataState("unavailable");failures++;}
          return;
        }
        if(value.serverId&&value.serverId!==serverId)throw Error("Active server changed");
        input.setDocker(value);input.setDataState("ready");failures=0;return;
      }
      const direct=raw as {data:unknown;refreshing:boolean;stale:boolean};
      const wrapped="data" in direct&&typeof direct.refreshing==="boolean"&&typeof direct.stale==="boolean";
      const value=wrapped?direct.data:raw;
      if(wrapped)refreshing=direct.refreshing;
      if(value){
        if(tab==="array")input.setArrayData(value as ArrayData);
        if(tab==="shares")input.setSharesData(value as SharesData);
        if(tab==="vms")input.setVmsData(value as VmsData);
        input.setDataState(wrapped&&direct.stale?"unavailable":"ready");failures=wrapped&&direct.stale?failures+1:0;
      }else if(wrapped&&direct.refreshing){input.setDataState("loading");failures=0;}
      else{input.setDataState("unavailable");failures++;}
    }
    async function poll(){
      if(stopped||running||streamReady||hidden()||tab==="terminal")return;
      running=true;const request=new AbortController();controller=request;
      const headers={"x-unraid-server-id":serverId!};
      const opts={signal:request.signal,timeoutMs:DATA_TIMEOUT_MS,cache:"no-store",headers} as const;
      try{
        const paths={array:"/api/array",shares:"/api/shares",docker:"/api/docker",vms:"/api/vms"};
        const params=new URLSearchParams({part:"progressive",intervalMs:String(input.updateIntervalMs),cores:input.coresExpanded?"1":"0"});
        const raw=await callApi<unknown>(tab==="overview"?`/api/overview?${params}`:paths[tab],tab==="docker"?{...opts,headers:{...headers,"x-unraid-docker-progressive":"1","x-unraid-docker-interval":String(input.updateIntervalMs)}}:opts);
        if(valid()&&!request.signal.aborted&&!streamReady)consume(raw);
      }catch{if(valid()&&!request.signal.aborted&&!streamReady)unavailable();}
      finally{running=false;controller=null;schedule();}
    }
    function schedule(){
      if(stopped||hidden()||streamReady||!fallback)return;
      window.clearTimeout(timer);
      const delay=refreshing?500:Math.min(MAX_BACKOFF_MS,input.updateIntervalMs*Math.min(8,2**failures));
      timer=window.setTimeout(poll,delay);
    }
    function failed(){
      if(!valid()||hidden())return;
      const wasConnected=streamReady;streamReady=false;telemetrySession.current=null;streamAbort?.abort();streamAbort=null;
      if(wasConnected)unavailable();
      fallback=true;void poll();
      // A failed upgrade on an old deployment keeps the compatible HTTP
      // reader active. Retry at existing configuration refresh cadence.
      window.clearTimeout(retryTimer);retryTimer=window.setTimeout(()=>void startStream(),CONFIG_REFRESH_MS);
    }
    async function startStream(){
      if(stopped||hidden()||streamAbort||tab==="terminal")return;
      const abort=new AbortController();streamAbort=abort;
      const ws=await connectTelemetry({serverId:serverId!,view:tab,intervalMs:input.updateIntervalMs,cores:input.coresExpanded,signal:abort.signal,
        onSession:id=>{if(valid()&&!abort.signal.aborted)telemetrySession.current=id;},
        onSnapshot:value=>{
          if(!valid()||abort.signal.aborted)return;
          streamReady=true;fallback=false;window.clearTimeout(timer);window.clearTimeout(retryTimer);controller?.abort();
          try{consume(value);}catch{failed();}
        },onFailure:failed});
      if(!ws&&!abort.signal.aborted)failed();
    }
    function onVisibility(){
      if(hidden()){
        window.clearTimeout(timer);window.clearTimeout(retryTimer);streamReady=false;fallback=false;
        streamAbort?.abort();streamAbort=null;controller?.abort();telemetrySession.current=null;
      }else void startStream();
    }
    document.addEventListener("visibilitychange",onVisibility);
    void startStream();
    return()=>{stopped=true;streamAbort?.abort();telemetrySession.current=null;controller?.abort();window.clearTimeout(timer);window.clearTimeout(retryTimer);document.removeEventListener("visibilitychange",onVisibility);};
  },[input.tab,input.activeServerId,input.profileKey,input.setupDone,input.offline,input.updateIntervalMs,input.reloadNonce,input.coresExpanded,
    input.setDataProfileKey,input.setDataState,input.setOverview,input.setArrayData,input.setSharesData,input.setDocker,input.setVmsData]);
}
