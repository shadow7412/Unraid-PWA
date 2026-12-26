import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { callApi } from "../api";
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
  useEffect(()=>{
    let stopped=false;let timer:number;let controller:AbortController|null=null;let restartPending=false;
    async function refresh(){
      if(stopped||controller)return;
      const request=new AbortController();controller=request;
      try {
        const status=await callApi<ServerStatus>("/api/servers/status",{signal:request.signal,cache:"no-store"});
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
    function onVisibility(){if(!hidden()){window.clearTimeout(timer);void refresh();}}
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
    let stopped=false;let timer:number;let running=false;let controller:AbortController|null=null;let failures=0;
    let refreshing=false;
    input.setDataState("loading");
    async function poll(){
      if(stopped||running)return;
      if(hidden()){schedule();return;}
      running=true;const request=new AbortController();controller=request;
      const opts={signal:request.signal,timeoutMs:DATA_TIMEOUT_MS,cache:"no-store",headers:{"x-unraid-server-id":serverId!}} as const;
      const valid=()=>!stopped&&!request.signal.aborted&&knownScope.current===profileKey;
      try{
        switch(tab){
          case "overview":{
            const params=new URLSearchParams({
              part:"progressive",intervalMs:String(input.updateIntervalMs),cores:input.coresExpanded?"1":"0",
            });
            const snapshot=await callApi<OverviewSnapshot>(`/api/overview?${params}`,opts);
            if(!valid())return;
            if(!snapshot||typeof snapshot!=="object"||typeof snapshot.refreshing!=="boolean"||
                !snapshot.sections||typeof snapshot.sections!=="object"||Array.isArray(snapshot.sections)||
                Object.values(snapshot.sections).some(section=>!section||typeof section!=="object"||
                  !["loading","ready","stale","unavailable"].includes(section.state)||
                  (section.updatedAt!==null&&(typeof section.updatedAt!=="number"||!Number.isFinite(section.updatedAt))))||
                (snapshot.overview!==null&&(!snapshot.overview||typeof snapshot.overview!=="object"||Array.isArray(snapshot.overview))))
              throw new Error("Invalid dashboard snapshot");
            refreshing=snapshot.refreshing;
            input.setOverview(previous=>mergeOverviewSnapshot(previous,snapshot));
            // A useful partial snapshot is immediately visible. The BFF owns
            // native refresh scheduling; reading its snapshot never fans out.
            if(snapshot.overview&&Object.values(snapshot.sections).some(section=>section.updatedAt!==null)){
              input.setDataState("ready");failures=0;
            }else if(snapshot.refreshing){
              input.setDataState("loading");failures=0;
            }else{
              input.setDataState("unavailable");failures++;
            }
            return;
          }
          case "array":{const value=await callApi<ArrayData>("/api/array",opts);if(valid())input.setArrayData(value);break;}
          case "shares":{const value=await callApi<SharesData>("/api/shares",opts);if(valid())input.setSharesData(value);break;}
          case "docker":{
            const value=await callApi<DockerData|{docker:DockerData|null;refreshing:boolean;updatedAt:number|null;stale:boolean;organizerRefreshing:boolean}>(
              "/api/docker",{...opts,headers:{...opts.headers,"x-unraid-docker-progressive":"1","x-unraid-docker-interval":String(input.updateIntervalMs)}});
            if(!valid())return;
            // A legacy BFF may still return a complete stand-alone inventory.
            if(!value||typeof value!=="object")throw Error("Invalid Docker inventory");
            if("docker" in value){
              if(typeof value.refreshing!=="boolean"||typeof value.stale!=="boolean"||typeof value.organizerRefreshing!=="boolean")throw Error("Invalid Docker snapshot");
              refreshing=value.refreshing;
              if(value.docker){
                if(value.docker.serverId!==serverId)throw Error("Active server changed");
                input.setDocker({...value.docker,organizerRefreshing:value.organizerRefreshing,inventoryStale:value.stale});
                input.setDataState(value.stale?"unavailable":"ready");
                failures=value.stale?failures+1:0;
              }else if(value.refreshing){input.setDataState("loading");failures=0;}
              else{input.setDataState("unavailable");failures++;}
              return;
            }
            if(value.serverId&&value.serverId!==serverId)throw Error("Active server changed");
            input.setDocker(value);break;
          }
          case "vms":{const value=await callApi<VmsData>("/api/vms",opts);if(valid())input.setVmsData(value);break;}
        }
        if(valid()){input.setDataState("ready");failures=0;}
      }catch{
        if(valid()){
          refreshing=false;failures++;input.setDataState("unavailable");
          if(tab==="overview")input.setOverview(markStale);
          if(tab==="docker")input.setDocker(previous=>previous?{...previous,inventoryStale:true}:null);
        }
      }finally{
        running=false;controller=null;schedule();
      }
    }
    function schedule(){
      if(stopped)return;
      window.clearTimeout(timer);
      // During a refresh these polls read BFF memory, not native telemetry.
      const delay=refreshing?500:Math.min(MAX_BACKOFF_MS,input.updateIntervalMs*Math.min(8,2**failures));
      timer=window.setTimeout(poll,delay);
    }
    function onVisibility(){if(!hidden()){window.clearTimeout(timer);void poll();}}
    document.addEventListener("visibilitychange",onVisibility);
    void poll();
    return()=>{stopped=true;window.clearTimeout(timer);controller?.abort();document.removeEventListener("visibilitychange",onVisibility);};
  },[input.tab,input.activeServerId,input.profileKey,input.setupDone,input.offline,input.updateIntervalMs,input.reloadNonce,input.coresExpanded,
    input.setDataProfileKey,input.setDataState,input.setOverview,input.setArrayData,input.setSharesData,input.setDocker,input.setVmsData]);
}
