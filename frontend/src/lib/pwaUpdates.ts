import {useSyncExternalStore, useLayoutEffect} from "react";

export const installedBuild = import.meta.env.VITE_BUILD_REVISION || (import.meta.env.DEV ? "Development" : "Unknown");

type Phase = "starting" | "current" | "available" | "applying" | "reload-ready" | "failed" | "unsupported";
type UpdateState = {
  phase: Phase;
  checking: boolean;
  online: boolean;
  blocked: boolean;
  error: string | null;
};

let snapshot: UpdateState = {phase:"starting",checking:false,online:navigator.onLine,blocked:false,error:null};
const listeners=new Set<()=>void>();
const blockers=new Set<symbol>();
let registration:ServiceWorkerRegistration|null=null;
let starting=false;
let checking=false;
let requested:ServiceWorker|null=null;
let activationTimer:number|undefined;
let lastController:ServiceWorker|null=null;
let needsReload=false;
let reloading=false;
const observedWorkers=new WeakSet<ServiceWorker>();

function publish(patch:Partial<UpdateState>) {
  const next={...snapshot,...patch};
  if(Object.keys(patch).every(key=>next[key as keyof UpdateState]===snapshot[key as keyof UpdateState]))return;
  snapshot=next;
  listeners.forEach(listener=>listener());
}

export function usePwaUpdate():UpdateState {
  return useSyncExternalStore(listener=>{listeners.add(listener);return()=>{listeners.delete(listener);};},()=>snapshot);
}

// Every host, inline and popped-out terminal owns a blocker for the lifecycle
// of its opening/allocated shell. Worker activation elsewhere cannot reload it.
export function usePwaReloadBlock(active:boolean) {
  useLayoutEffect(()=>{
    if(!active)return;
    const token=Symbol();
    blockers.add(token);publish({blocked:true});
    return()=>{blockers.delete(token);publish({blocked:blockers.size>0});};
  },[active]);
}

function clearActivation() {
  if(activationTimer!==undefined)window.clearTimeout(activationTimer);
  activationTimer=undefined;
  requested=null;
}

function fail(message:string) {
  clearActivation();
  publish({phase:"failed",checking:false,error:message});
}

function reload() {
  if(reloading||!navigator.onLine||blockers.size)return;
  reloading=true;
  window.location.reload();
}

function observeWorker(worker:ServiceWorker) {
  if(observedWorkers.has(worker))return;
  observedWorkers.add(worker);
  let wasActivated=worker.state==="activated";
  const changed=()=>{
    if(worker.state==="activated")wasActivated=true;
    if(worker.state==="installed"&&(registration?.active||navigator.serviceWorker.controller)&&worker!==navigator.serviceWorker.controller){
      if(!requested)publish({phase:"available",error:null});
    }else if(worker.state==="redundant"&&!wasActivated&&worker!==lastController&&(!registration?.waiting||registration.waiting===worker)){
      // Installing a failed update must leave the incumbent worker and shell
      // untouched. The same server build can be retried after a transient error.
      fail("The update could not be installed. Your current build is still running.");
    }else if(worker.state==="activated"&&requested===worker&&navigator.serviceWorker.controller===worker){
      // State and controlling events are ordered differently across browsers.
      // Retain the initiating worker until it controls this document.
      controllerChanged();
    }
  };
  worker.addEventListener("statechange",changed);
  changed();
}

function observeRegistration() {
  if(!registration)return;
  if(registration.installing)observeWorker(registration.installing);
  if(registration.waiting){
    observeWorker(registration.waiting);
    if(!requested)publish({phase:"available",error:null});
  }else if(needsReload&&!requested){
    publish({phase:"reload-ready",error:null});
  }else if(!requested&&snapshot.phase==="starting"&&registration.active){
    publish({phase:"current",error:null});
  }
}

function controllerChanged() {
  const next=navigator.serviceWorker.controller;
  if(!next||next===lastController)return;
  const wasControlled=lastController!==null;
  lastController=next;
  const initiated=requested===next;
  clearActivation();
  if(!wasControlled&&!initiated&&!needsReload){
    // The first service worker acquisition is not an application update.
    publish({phase:"current",error:null});
    return;
  }
  needsReload=true;
  publish({phase:"reload-ready",error:null});
  // Only the tab where the user pressed Update now reloads automatically,
  // once, and only if a shell hasn't started while activation was in progress.
  if(initiated&&navigator.onLine&&blockers.size===0)reload();
}

async function register() {
  if(starting||registration||!navigator.onLine)return;
  starting=true;
  try{
    registration=await navigator.serviceWorker.register("/sw.js",{updateViaCache:"none"});
    registration.addEventListener("updatefound",observeRegistration);
    observeRegistration();
    if(registration.active&&!registration.waiting&&!registration.installing)await checkForPwaUpdate();
  }catch{
    if(navigator.onLine)fail("Could not register the update service. Retry when connected.");
  }finally{starting=false;}
}

export async function checkForPwaUpdate() {
  if(!import.meta.env.PROD||!("serviceWorker" in navigator)||checking||requested||!navigator.onLine)return;
  if(!registration){await register();return;}
  if(registration.waiting){observeRegistration();return;}
  if(registration.installing)return;
  checking=true;
  publish({checking:true,error:null,phase:needsReload?"reload-ready":"current"});
  try{
    await registration.update();
    observeRegistration();
    if(!registration.waiting&&!registration.installing&&!needsReload&&snapshot.phase!=="failed")publish({phase:"current",error:null});
  }catch{
    if(navigator.onLine)fail("Could not check for an update. Your current build is still running.");
  }finally{checking=false;publish({checking:false});}
}

export function applyPwaUpdate() {
  if(requested||reloading||!navigator.onLine||blockers.size)return;
  const waiting=registration?.waiting;
  if(waiting){
    requested=waiting;
    observeWorker(waiting);
    publish({phase:"applying",error:null});
    // Installation already completed. If cache housekeeping/activation fails
    // to finish, allow a retry instead of leaving a permanent busy indicator.
    // This deadline is feedback only; it never reloads or forces activation.
    activationTimer=window.setTimeout(()=>{
      if(requested!==waiting)return;
      clearActivation();
      if(waiting.state==="activated"){
        needsReload=true;
        publish({phase:"reload-ready",error:null});
      }else{
        fail("The new build did not activate. Retry the update.");
      }
    },15_000);
    try{waiting.postMessage({type:"SKIP_WAITING"});}
    catch{fail("Could not activate the new build. Retry the update.");}
  }else if(needsReload){
    reload();
  }
}

export function retryPwaUpdate() {
  if(registration?.waiting){
    // Retrying an activation is still an explicit user action; if a
    // terminal opened in the meantime, expose the disabled waiting prompt.
    observeRegistration();
    if(!blockers.size)applyPwaUpdate();
  }else{
    void checkForPwaUpdate();
  }
}

export function startPwaUpdates() {
  if(!import.meta.env.PROD||!("serviceWorker" in navigator)){
    publish({phase:"unsupported"});return;
  }
  lastController=navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange",controllerChanged);
  const check=()=>{if(document.visibilityState==="visible")void checkForPwaUpdate();};
  window.addEventListener("online",()=>{publish({online:true});check();});
  window.addEventListener("offline",()=>publish({online:false}));
  window.addEventListener("focus",check);
  document.addEventListener("visibilitychange",check);
  // While an open foreground app is in use, discover a new deployment without
  // requiring a reload or waiting a full browser update cycle. This only checks
  // the worker script, never the Unraid native API.
  window.setInterval(check,60_000);
  void register();
}
