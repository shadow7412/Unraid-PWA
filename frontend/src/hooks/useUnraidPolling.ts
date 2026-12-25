import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { callApi } from "../api";
import type { ArrayData, DockerData, Overview, ServerRecord, SharesData, Tab, VmsData } from "../types";

export type DataState = "loading" | "ready" | "unavailable";
type Setter<T> = Dispatch<SetStateAction<T>>;
type ServerStatus = {configured:boolean;id?:string;baseUrl?:string;name?:string;accentColor?:string;trustSelfSigned?:boolean;scopes?:string[];canWrite?:boolean};
type ServerList = {activeServerId:string|null;servers:ServerRecord[]};
type OverviewDetails=Pick<Overview,"dashboard"|"availability"|"ups"|"accessUrls"|"notifications"|"unreadNotifications"|"dockerSummary"|"vmSummary">;
type Input = {
  tab:Tab;activeServerId:string|null;setupDone:boolean;offline:boolean;updateIntervalMs:number;reloadNonce:number;
  setSetupDone:Setter<boolean>;setConfigurationKnown:Setter<boolean>;setOffline:Setter<boolean>;
  setDataState:Setter<DataState>;setDataServerId:Setter<string|null>;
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

function withDetails(core:Overview,details:OverviewDetails|null,state:Overview["detailsState"]):Overview {
  if(!details)return {...core,detailsState:state};
  return {...core,availability:{...core.availability,...details.availability},
    dashboard:details.dashboard?{...details.dashboard,cpu:{...details.dashboard.cpu,logicalLoads:core.dashboard?.cpu?.logicalLoads??details.dashboard.cpu?.logicalLoads??[]}}:core.dashboard,
    ups:details.ups,notifications:details.notifications,unreadNotifications:details.unreadNotifications,accessUrls:details.accessUrls,
    dockerSummary:details.dockerSummary,vmSummary:details.vmSummary,detailsState:state};
}

// The BFF configuration and each active native data view have independent
// lifecycles. A failing native API must not toggle authentication or nav state.
export function useUnraidPolling(input:Input):void {
  const knownScope=useRef<string|null>(null);
  const detailsCache=useRef<{serverId:string;details:OverviewDetails;at:number}|null>(null);
  const lastDetailsAttempt=useRef(0);
  const detailsFailed=useRef(false);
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
    const {activeServerId:serverId,tab}=input;
    if(knownScope.current!==serverId){
      knownScope.current=serverId;detailsCache.current=null;lastDetailsAttempt.current=0;detailsFailed.current=false;
      input.setOverview(null);input.setArrayData(null);input.setSharesData(null);input.setDocker(null);input.setVmsData(null);
      input.setDataServerId(serverId);
    }
    if(!serverId||!input.setupDone||input.offline||tab==="terminal")return;
    let stopped=false;let timer:number;let running=false;let controller:AbortController|null=null;let failures=0;
    input.setDataState("loading");
    async function poll(){
      if(stopped||running)return;
      if(hidden()){schedule();return;}
      running=true;const request=new AbortController();controller=request;
      const opts={signal:request.signal,timeoutMs:DATA_TIMEOUT_MS,cache:"no-store",headers:{"x-unraid-server-id":serverId!}} as const;
      const valid=()=>!stopped&&!request.signal.aborted&&knownScope.current===serverId;
      try{
        switch(tab){
          case "overview":{
            const core=await callApi<Overview>("/api/overview?part=core",opts);
            if(!valid())return;
            const cached=detailsCache.current?.serverId===serverId?detailsCache.current.details:null;
            const detailDue=Date.now()-lastDetailsAttempt.current>=CONFIG_REFRESH_MS;
            input.setOverview(withDetails(core,cached,cached?(detailsFailed.current?"stale":"ready"):detailDue?"loading":"unavailable"));
            // Publish real core telemetry immediately. Optional details cannot
            // block first useful paint or a working dashboard.
            input.setDataState("ready");failures=0;
            if(detailDue){
              lastDetailsAttempt.current=Date.now();
              try{
                const details=await callApi<OverviewDetails>("/api/overview?part=details",opts);
                if(valid()){
                  detailsCache.current={serverId:serverId!,details,at:Date.now()};detailsFailed.current=false;
                  input.setOverview(withDetails(core,details,"ready"));
                }
              }catch{if(valid()){detailsFailed.current=true;input.setOverview(withDetails(core,cached,cached?"stale":"unavailable"));}else lastDetailsAttempt.current=0;}
            }
            break;
          }
          case "array":{const value=await callApi<ArrayData>("/api/array",opts);if(valid())input.setArrayData(value);break;}
          case "shares":{const value=await callApi<SharesData>("/api/shares",opts);if(valid())input.setSharesData(value);break;}
          case "docker":{const value=await callApi<DockerData>("/api/docker",opts);if(valid()){
            if(value.serverId&&value.serverId!==serverId)throw new Error("Active server changed");
            input.setDocker(value);
          }break;}
          case "vms":{const value=await callApi<VmsData>("/api/vms",opts);if(valid())input.setVmsData(value);break;}
        }
        if(valid()){input.setDataState("ready");failures=0;}
      }catch{
        if(valid()){failures++;input.setDataState("unavailable");}
      }finally{
        running=false;controller=null;schedule();
      }
    }
    function schedule(){
      if(stopped)return;
      window.clearTimeout(timer);
      const delay=Math.min(MAX_BACKOFF_MS,input.updateIntervalMs*Math.min(8,2**failures));
      timer=window.setTimeout(poll,delay);
    }
    function onVisibility(){if(!hidden()){window.clearTimeout(timer);void poll();}}
    document.addEventListener("visibilitychange",onVisibility);
    void poll();
    return()=>{stopped=true;window.clearTimeout(timer);controller?.abort();document.removeEventListener("visibilitychange",onVisibility);};
  },[input.tab,input.activeServerId,input.setupDone,input.offline,input.updateIntervalMs,input.reloadNonce,
    input.setDataServerId,input.setDataState,input.setOverview,input.setArrayData,input.setSharesData,input.setDocker,input.setVmsData]);
}
