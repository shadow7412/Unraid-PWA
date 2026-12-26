import {useEffect, useState, useSyncExternalStore} from "react";
import {terminalAvailability, type TerminalAvailability} from "./lib/directTerminal";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { FrostedCard } from "./components/FrostedCard";
import { SectionHeader } from "./components/SectionHeader";
import { SkeletonLine } from "./components/SkeletonLine";
import { Toast } from "./components/Toast";
import {PwaUpdateControls} from "./components/PwaUpdate";
import { AppHeader } from "./components/app/AppHeader";
import { AppTabBar } from "./components/app/AppTabBar";
import { ArrayTab } from "./components/app/ArrayTab";
import { DockerDetailsDialog } from "./components/app/DockerDetailsDialog";
import { DockerTab } from "./components/app/DockerTab";
import { DirectTerminal } from "./components/app/DirectTerminal";
import { OverviewTab } from "./components/app/OverviewTab";
import { SettingsDialog } from "./components/app/SettingsDialog";
import { SetupForm } from "./components/app/SetupForm";
import { SharesTab } from "./components/app/SharesTab";
import { VmDetailsDialog } from "./components/app/VmDetailsDialog";
import { VmsTab } from "./components/app/VmsTab";
import { dockerDeleteTarget,hasDockerDeleteScopes } from "./lib/ui";
import { arrayActionForState } from "./lib/arrayAction";
import { useUnraidAppController } from "./hooks/useUnraidAppController";

// Match the desktop ribbon CSS, including mouse/trackpad capability. A
// wide touchscreen keeps the same full-screen terminal and footer as mobile.
const desktopQuery = "(min-width: 940px) and (hover: hover) and (pointer: fine)";
const subscribeDesktop = (listener:()=>void) => {
  const media=window.matchMedia(desktopQuery);
  media.addEventListener("change",listener);
  return ()=>media.removeEventListener("change",listener);
};
const isDesktop = ()=>window.matchMedia(desktopQuery).matches;

export default function App() {
  const app = useUnraidAppController();
  const desktop=useSyncExternalStore(subscribeDesktop,isDesktop);
  const [terminalAccess,setTerminalAccess]=useState<{serverId:string;baseUrl:string;access:TerminalAvailability;verified:boolean}|null>(null);
  const [terminalRefresh,setTerminalRefresh]=useState(0);
  const activeServer=app.activeServer;
  const terminalConfig=terminalAccess?.serverId===activeServer?.id&&terminalAccess?.baseUrl===activeServer?.baseUrl?terminalAccess:undefined;
  const hostTerminalVisible=terminalConfig?.access.host===true;
  const consoleVisible=terminalConfig?.access.container===true;
  const terminalVerified=terminalConfig?.verified===true&&!app.offline;
  useEffect(()=>{
    let timer:number;let controller:AbortController|null=null;let stopped=false;
    if(!activeServer||!app.setupDone){setTerminalAccess(null);return;}
    const server=activeServer;
    const markUnverified=()=>setTerminalAccess(old=>old?.serverId===server.id&&old.baseUrl===server.baseUrl?{...old,verified:false}:{serverId:server.id,baseUrl:server.baseUrl,access:{host:false,container:false},verified:false});
    if(app.offline){markUnverified();return;}
    async function refresh(){
      if(stopped||controller)return;
      controller=new AbortController();
      const request=controller;
      try{
        const access=await terminalAvailability(server,request.signal);
        if(!stopped&&!request.signal.aborted)setTerminalAccess({serverId:server.id,baseUrl:server.baseUrl,access,verified:true});
      }catch{if(!stopped&&!request.signal.aborted)markUnverified();}
      finally{
        controller=null;
        if(!stopped)timer=window.setTimeout(refresh,30000); // same cadence as broker authorization rechecks
      }
    }
    const visible=()=>{if(document.visibilityState==="visible"){window.clearTimeout(timer);void refresh();}};
    document.addEventListener("visibilitychange",visible);
    void refresh();
    return()=>{stopped=true;controller?.abort();window.clearTimeout(timer);document.removeEventListener("visibilitychange",visible);};
  },[activeServer?.id,activeServer?.baseUrl,app.setupDone,app.offline,terminalRefresh,app.settingsOpen]);
  const selectedDocker = app.selectedDocker;
  const selectedVm = app.selectedVm;
  const showSetupForm = app.configurationKnown && (!app.setupDone || app.addServerOpen);
  const viewHasData=app.tab==="overview"?!!app.overview&&(!app.overview.sections||Object.values(app.overview.sections).some(section=>section.updatedAt!==null)):app.tab==="array"?!!app.arrayData:app.tab==="shares"?!!app.sharesData:app.tab==="docker"?!!app.docker:app.tab==="vms"?!!app.vmsData:true;
  const dataWrite=app.canWriteControls&&!app.offline&&app.dataState==="ready"&&viewHasData;
  const pendingArray=app.pendingAction?.target==="array"?app.pendingAction:null;
  const arrayConfirmationValid=!!pendingArray&&app.tab==="array"&&dataWrite&&
    app.activeServerId===pendingArray.serverId&&app.profileKey===pendingArray.profileKey&&
    arrayActionForState(app.arrayData?.state)===pendingArray.action;
  const pendingDelete=app.pendingAction?.target==="docker-delete"?app.pendingAction:null;
  const currentDelete=dockerDeleteTarget(selectedDocker??undefined,app.activeServerId,app.profileKey);
  const canDelete=!!currentDelete&&app.tab==="docker"&&dataWrite&&
    app.docker?.serverId===app.activeServerId&&!app.docker.inventoryStale&&hasDockerDeleteScopes(app.scopeInfo)&&!app.dockerAction;
  const deleteConfirmationValid=canDelete&&!!pendingDelete&&!!currentDelete&&
    pendingDelete.id===currentDelete.id&&pendingDelete.name===currentDelete.name&&pendingDelete.state===currentDelete.state&&
    pendingDelete.serverId===currentDelete.serverId&&pendingDelete.profileKey===currentDelete.profileKey;
  const terminalMode = app.setupDone && hostTerminalVisible && app.tab === "terminal" && !app.addServerOpen;
  const desktopRibbon=desktop&&app.setupDone&&!app.addServerOpen;
  const navigation=app.setupDone&&!app.addServerOpen
    ? <AppTabBar tab={app.tab} onChange={app.setTab} terminalVisible={hostTerminalVisible} terminalVerified={terminalVerified}/>
    : null;

  useEffect(()=>{
    if (!terminalMode || !window.visualViewport) return;
    const viewport = window.visualViewport;
    const update = () => document.documentElement.style.setProperty("--terminal-viewport-height",`${viewport.height}px`);
    update();
    viewport.addEventListener("resize",update);
    return ()=>{
      viewport.removeEventListener("resize",update);
      document.documentElement.style.removeProperty("--terminal-viewport-height");
    };
  },[terminalMode]);

  return (
    <main className={`app theme-${app.themeMode}${terminalMode ? " app-terminal" : ""}`} style={app.appStyle}>
      <div className="gradient" />

      <section className="panel">
        {(!terminalMode||desktopRibbon) && <AppHeader
          desktopNavigation={desktopRibbon?navigation:undefined}
          setupDone={app.setupDone}
          tab={app.tab}
          headerServerName={app.headerServerName}
          offline={app.offline}
          dataState={app.dataState}
          onRetry={app.refreshData}
          servers={app.servers}
          activeServerId={app.activeServerId}
          onActivateServer={(id) => {
            void app.activateServer(id);
          }}
          onOpenSettings={() => app.setSettingsOpen(true)}
        />}

        {!terminalMode&&!desktopRibbon&&navigation}

        {!terminalMode&&<PwaUpdateControls/>}

        {!app.configurationKnown && (
          <FrostedCard>
            <SectionHeader title={app.offline ? "Unable to connect" : "Connecting to Unraid"} />
            {app.offline ? <p role="status">Could not check server configuration. Retrying automatically.</p> : <SkeletonLine />}
          </FrostedCard>
        )}

        {showSetupForm && (
          <SetupForm
            title={app.setupDone ? "Add server" : "First run setup"}
            scopeInfo={app.scopeInfo}
            missingScopes={app.missingScopes}
            serverName={app.serverName}
            serverUrl={app.serverUrl}
            apiKey={app.apiKey}
            trustSelfSigned={app.trustSelfSigned}
            managementAccessUrl={app.managementAccessUrl}
            isTestingSetup={app.isTestingSetup}
            isSavingSetup={app.isSavingSetup}
            onServerNameChange={app.setServerName}
            onServerUrlChange={app.setServerUrl}
            onApiKeyChange={app.setApiKey}
            onTrustSelfSignedChange={app.setTrustSelfSigned}
            onTestConnection={() => {
              void app.handleTestConnection();
            }}
            onCancel={app.addServerOpen ? () => app.setAddServerOpen(false) : undefined}
            onSubmit={() => {
              void app.handleSetup();
            }}
          />
        )}

        {app.setupDone&&!showSetupForm&&app.tab!=="terminal"&&app.tab!=="overview"&&(!viewHasData||app.dataState==="unavailable"||app.offline)&&(
          <FrostedCard>
            <SectionHeader title={app.offline?"Connection unavailable":app.dataState==="unavailable"?"Native API unavailable":"Loading "+(app.tab==="array"?"storage":app.tab)} />
            {app.offline||app.dataState==="unavailable"?
              <><p role="status">{viewHasData?"Showing last known data; controls disabled until refreshed.":"Server configuration is available, but live data is not. Retrying automatically."}</p><button type="button" onClick={app.refreshData}>Retry</button></>:
              <SkeletonLine/>}
          </FrostedCard>
        )}

        {app.setupDone && !showSetupForm && app.tab === "overview" && (
          <OverviewTab
            overview={app.overview??{sections:{}}}
            coresExpanded={app.coresExpanded}
            onCoresExpandedChange={app.setCoresExpanded}
            docker={app.docker}
            vms={app.vmsData}
            onNavigate={app.setTab}
            canWriteControls={dataWrite}
            archivingNotificationId={app.archivingNotificationId}
            onArchiveNotification={(notificationId) => {
              void app.archiveNotificationById(notificationId);
            }}
          />
        )}

        {app.setupDone && app.tab === "array" && app.arrayData && (
          <ArrayTab
            arrayData={app.arrayData}
            activeServerId={app.activeServerId}
            serverBaseUrl={app.activeServer?.baseUrl??""}
            canWriteControls={dataWrite&&!app.arrayActionRunning&&!!app.activeServerId&&!!app.profileKey}
            onRequestArrayAction={(action) => {
              if(app.activeServerId&&app.profileKey&&dataWrite&&!app.arrayActionRunning)
                app.setPendingAction({ target: "array", action,serverId:app.activeServerId,profileKey:app.profileKey });
            }}
          />
        )}

        {app.setupDone && app.tab === "shares" && app.sharesData && <SharesTab shares={app.sharesData.shares} />}

        {app.setupDone&&!showSetupForm&&app.tab==="terminal"&&!terminalMode&&(
          <FrostedCard>
            <SectionHeader title={terminalVerified||app.offline||terminalConfig?"Terminal unavailable":"Checking terminal access"}/>
            <p role="status">{terminalVerified?"Host terminal is not configured or allowed for this server.":app.offline?"Terminal requires an online connection.":terminalConfig?"Could not verify terminal access. Retrying automatically.":"Waiting for terminal authorization."}</p>
            {!app.offline&&!terminalVerified&&<button type="button" onClick={()=>setTerminalRefresh(value=>value+1)}>Retry</button>}
          </FrostedCard>
        )}
        {terminalMode && (
          <DirectTerminal key={app.activeServerId ?? "none"} server={app.activeServer} target={{type:"host"}}
            enabled={app.configurationKnown && terminalVerified && app.canWriteControls && !app.addServerOpen}/>
        )}

        {app.setupDone && app.tab === "docker" && app.docker && (
          <DockerTab
            key={app.activeServerId ?? "default"}
            docker={app.docker}
            activeServerId={app.activeServerId}
            canWriteControls={dataWrite&&!app.dockerAction}
            dockerSearch={app.dockerSearch}
            onDockerSearchChange={app.setDockerSearch}
            onOpenContainerInfo={app.setDockerInfoOpenId}
          />
        )}

        {app.setupDone && app.tab === "docker" && selectedDocker && (
          <DockerDetailsDialog
            container={app.docker?.inventoryStale?{...selectedDocker,updateStatus:undefined}:selectedDocker}
            activeServerBaseUrl={app.activeServer?.baseUrl}
            nativeServer={app.activeServer}
            consoleVisible={consoleVisible}
            logsEnabled={!app.offline && app.dataState==="ready" && app.docker?.serverId === app.activeServerId}
            nativeConsoleEnabled={terminalVerified && dataWrite && app.docker?.serverId === app.activeServerId}
            nativeEditorEnabled={hostTerminalVisible&&terminalVerified&&app.docker?.serverId===app.activeServerId}
            canWriteControls={dataWrite&&app.docker?.serverId===app.activeServerId&&!app.docker?.inventoryStale}
            actionBusy={Boolean(app.dockerAction)}
            canDelete={canDelete}
            onRequestDelete={()=>{if(canDelete&&currentDelete)app.setPendingAction(currentDelete);}}
            pendingAction={app.dockerAction?.containerId===selectedDocker.id&&app.dockerAction.serverId===app.activeServerId?app.dockerAction.action:null}
            onClose={() => app.setDockerInfoOpenId(null)}
            onTemplateSaved={()=>{app.setDockerInfoOpenId(null);app.refreshData();}}
            onFolderSaved={app.refreshData}
            onRequestUpdate={async template=>{
              if(!dataWrite||!app.activeServerId||app.docker?.serverId!==app.activeServerId||app.docker.inventoryStale||app.dockerAction||
                selectedDocker.composeProject||selectedDocker.updateStatus!=="UPDATE_AVAILABLE"||!terminalVerified||!hostTerminalVisible)return false;
              const id=selectedDocker.id;
              const ok=await app.runDockerImageUpdate(app.activeServerId,id,template);
              if(ok)app.setDockerInfoOpenId(current=>current===id?null:current);
              return ok;
            }}
            onRequestAction={(action) => {
              if(dataWrite&&app.activeServerId&&app.docker?.serverId===app.activeServerId&&!app.docker.inventoryStale&&!app.dockerAction)
                void app.runDockerAction(app.activeServerId,selectedDocker.id,action);
            }}
          />
        )}

        {app.setupDone && app.tab === "vms" && app.vmsData && (
          <VmsTab
            vmsData={app.vmsData}
            filteredVms={app.filteredVms}
            vmSearch={app.vmSearch}
            onVmSearchChange={app.setVmSearch}
            onOpenVmInfo={app.setVmInfoOpenId}
          />
        )}

        {app.setupDone && app.tab === "vms" && selectedVm && (
          <VmDetailsDialog
            vm={selectedVm}
            canWriteControls={dataWrite}
            onClose={() => app.setVmInfoOpenId(null)}
            onRequestAction={(action) =>
              app.setPendingAction({ target: "vm", id: selectedVm.id, action })
            }
          />
        )}

        <SettingsDialog
          open={app.setupDone && app.settingsOpen}
          servers={app.servers}
          activeServerId={app.activeServerId}
          renameInput={app.renameInput}
          apiKeyInput={app.apiKeyInput}
          themeMode={app.themeMode}
          updateIntervalMs={app.updateIntervalMs}
          onClose={() => app.setSettingsOpen(false)}
          onSshSettingsChanged={()=>setTerminalRefresh(n=>n+1)}
          onActivateServer={(id) => {
            void app.activateServer(id);
          }}
          onStartRename={(id, currentName) =>
            app.setRenameInput((prev) => ({
              ...prev,
              [id]: currentName,
            }))
          }
          onRenameInputChange={(id, value) =>
            app.setRenameInput((prev) => ({
              ...prev,
              [id]: value,
            }))
          }
          onApiKeyInputChange={(id, value) =>
            app.setApiKeyInput((prev) => ({
              ...prev,
              [id]: value,
            }))
          }
          onSaveRename={(id) => {
            void app.renameServerById(id);
          }}
          onSaveApiKey={(id) => {
            void app.replaceServerApiKey(id);
          }}
          onRemoveServer={(id) => {
            void app.removeServer(id);
          }}
          onSetServerTrustSelfSigned={(id, value) => {
            void app.setServerTrustSelfSigned(id, value);
          }}
          onSetServerAccentColor={(id, value) => {
            void app.setServerAccentColor(id, value);
          }}
          onAddServer={app.openAddServerFlow}
          onThemeModeChange={(mode) => {
            void app.saveAppSettings(mode, app.accentColor);
          }}
          onUpdateIntervalChange={app.setUpdateIntervalMs}
        />

        {terminalMode&&!desktopRibbon&&navigation}

        <ConfirmDialog
          open={Boolean(app.pendingAction)}
          title={pendingDelete?`Delete ${pendingDelete.name}?`:pendingArray?(pendingArray.action==="start"?"Start array?":"Stop array?"):"Confirm action"}
          confirmLabel={pendingDelete?"Confirm delete":pendingArray?(pendingArray.action==="start"?"Confirm start array":"Confirm stop array"):undefined}
          confirmDisabled={pendingDelete?!deleteConfirmationValid:!!pendingArray&&(!arrayConfirmationValid||app.arrayActionRunning)}
          cancelDefault={!!pendingArray||!!pendingDelete}
          destructive={!!pendingDelete}
          message={
            pendingDelete
              ? !deleteConfirmationValid?"Container status, identity or server changed. Cancel and reopen its details before deleting.":`Permanently delete ${pendingDelete.name}? A running or paused container will be forcibly stopped. Its writable container layer will be deleted; its image, volumes, appdata and template are retained.`
              : app.pendingAction
              ? app.pendingAction.target === "docker"
                ? `Do you want to ${app.pendingAction.action} container ${app.pendingAction.id}?`
                : app.pendingAction.target === "vm"
                  ? `Do you want to ${app.pendingAction.action} VM ${app.pendingAction.id}?`
                  : app.pendingAction.target==="docker-delete"?"":!arrayConfirmationValid?"Array status or server changed. Cancel and check the current state before trying again.":
                    app.pendingAction.action==="start"?"Start the array on the selected server?":
                    "Stop the array on the selected server? This can interrupt services using its disks."
              : ""
          }
          onCancel={() => app.setPendingAction(null)}
          onConfirm={() => {
            if(pendingDelete){
              if(!deleteConfirmationValid)return;
              const target=pendingDelete;
              void app.runDockerDelete(target).then(ok=>{
                if(ok)app.setDockerInfoOpenId(current=>current===target.id?null:current);
              });
              return;
            }
            if(pendingArray&&!arrayConfirmationValid){app.setPendingAction(null);return;}
            if(app.pendingAction?.target==="docker"&&(!dataWrite||app.docker?.inventoryStale)){app.setPendingAction(null);return;}
            void app.runAction();
          }}
        />

        <Toast message={app.message} variant={app.messageVariant} />
      </section>
    </main>
  );
}
