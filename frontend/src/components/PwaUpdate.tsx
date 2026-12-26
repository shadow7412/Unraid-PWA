import {RefreshCw} from "lucide-react";
import {applyPwaUpdate,checkForPwaUpdate,installedBuild,retryPwaUpdate,usePwaUpdate} from "../lib/pwaUpdates";

export function PwaUpdateControls({settings=false,header=false}:{settings?:boolean;header?:boolean}) {
  const state=usePwaUpdate();
  const actionable=state.phase==="available"||state.phase==="reload-ready";
  const busy=state.phase==="applying";
  const error=state.phase==="failed";
  if(!settings&&!actionable&&!busy&&!error)return null;

  const waitingForTerminal=(actionable||busy)&&state.blocked;
  const status=error?state.error:
    busy?"Installing update…":
    actionable?"A new build is available.":
    state.checking?"Checking for updates…":
    state.phase==="unsupported"?"Updates are unavailable in this browser or development build.":
    !state.online?"Offline. Reconnect to check for updates.":
    state.phase==="starting"?"Preparing the update service…":"No update available.";

  return <div className={settings?"pwa-update-settings":header?"pwa-update-header":"pwa-update-notice"} role={settings?undefined:"status"}>
    {settings&&<div className="pwa-installed-build"><strong>Installed build</strong><code>{installedBuild}</code></div>}
    <div className="pwa-update-copy">
      <span className={header&&actionable?"pwa-update-announcement":undefined}>{status}</span>
      {waitingForTerminal&&<small>Close the terminal before updating.</small>}
      {actionable&&!state.online&&<small>Reconnect before updating.</small>}
    </div>
    {actionable?<button type="button" disabled={!state.online||state.blocked} onClick={applyPwaUpdate}>
      <RefreshCw size={16} aria-hidden="true"/> Update now
    </button>:error?<button type="button" disabled={!state.online||state.checking} onClick={retryPwaUpdate}>Retry update</button>:
      settings&&state.phase!=="unsupported"&&!busy?<button className="secondary" type="button" disabled={!state.online||state.checking} onClick={()=>void checkForPwaUpdate()}>Check for updates</button>:null}
  </div>;
}
