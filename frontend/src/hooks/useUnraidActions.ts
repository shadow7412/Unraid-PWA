import { useRef,useState,type Dispatch,type SetStateAction } from "react";
import { callApi, getCsrfFromCookie, isApiAbortError } from "../api";
import {containerDigest} from "../lib/directTerminal";
import {templateRequest,type TemplateData} from "../lib/dockerTemplate";
import type { DockerAction, DockerDeleteTarget, PendingAction, ServerRecord } from "../types";

type ConnectionTestResponse = {
  ok: boolean;
  scopes: string[];
  missingScopes: string[];
  canWrite?: boolean;
};

type UseUnraidActionsInput = {
  serverName: string;
  serverUrl: string;
  apiKey: string;
  trustSelfSigned: boolean;
  renameInput: Record<string, string>;
  apiKeyInput: Record<string, string>;
  activeServerId: string | null;
  pendingAction: PendingAction | null;
  setMessage: Dispatch<SetStateAction<string>>;
  setMessageVariant: Dispatch<SetStateAction<"success" | "error" | undefined>>;
  setIsSavingSetup: Dispatch<SetStateAction<boolean>>;
  setIsTestingSetup: Dispatch<SetStateAction<boolean>>;
  setScopeInfo: Dispatch<SetStateAction<string[]>>;
  setMissingScopes: Dispatch<SetStateAction<string[]>>;
  setCanWriteFromServer: Dispatch<SetStateAction<boolean>>;
  setSetupDone: Dispatch<SetStateAction<boolean>>;
  setServers: Dispatch<SetStateAction<ServerRecord[]>>;
  setActiveServerId: Dispatch<SetStateAction<string | null>>;
  setThemeMode: Dispatch<SetStateAction<"dark" | "light">>;
  setAccentColor: Dispatch<SetStateAction<string>>;
  setTrustSelfSigned: Dispatch<SetStateAction<boolean>>;
  setReloadNonce: Dispatch<SetStateAction<number>>;
  onCredentialChanged:()=>void;
  setPendingAction: Dispatch<SetStateAction<PendingAction | null>>;
  setArchivingNotificationId: Dispatch<SetStateAction<string | null>>;
  setServerName: Dispatch<SetStateAction<string>>;
  setServerUrl: Dispatch<SetStateAction<string>>;
  setApiKey: Dispatch<SetStateAction<string>>;
  setApiKeyInput: Dispatch<SetStateAction<Record<string, string>>>;
  setAddServerOpen: Dispatch<SetStateAction<boolean>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
};

export function useUnraidActions(input: UseUnraidActionsInput) {
  const arrayRunning=useRef(false);
  const [arrayActionRunning,setArrayActionRunning]=useState(false);
  const dockerActionRef=useRef<{serverId:string;containerId:string;action:DockerAction|"delete"|"update"}|null>(null);
  const [dockerAction,setDockerAction]=useState(dockerActionRef.current);
  async function submitDockerAction(serverId:string,containerId:string,action:DockerAction|"delete",body?:{name:string;state:string}):Promise<boolean>{
    if(dockerActionRef.current||input.activeServerId!==serverId)return false;
    const operation={serverId,containerId,action};
    dockerActionRef.current=operation;setDockerAction(operation);
    input.setMessage("");input.setMessageVariant(undefined);
    try{
      await callApi(`/api/docker/${encodeURIComponent(containerId)}/${action}`,{
        method:"POST",headers:{"x-csrf-token":getCsrfFromCookie()??"","x-unraid-server-id":serverId},
        ...(body?{body:JSON.stringify(body)}:{}),
      });
      input.setMessage(action==="delete"?"Container deleted.":`Container ${action} requested.`);input.setMessageVariant("success");return true;
    }catch(error){
      input.setMessage(error instanceof Error?error.message:"Container action failed.");
      input.setMessageVariant("error");return false;
    }finally{
      input.setReloadNonce(current=>current+1);
      dockerActionRef.current=null;setDockerAction(null);
    }
  }
  async function runDockerImageUpdate(serverId:string,containerId:string,template:TemplateData):Promise<boolean>{
    const id=containerDigest(containerId);
    if(dockerActionRef.current||input.activeServerId!==serverId||!id||template.action!=="edit"||template.canUpdate!==true||!template.templateRevision)return false;
    const operation={serverId,containerId,action:"update" as const};
    dockerActionRef.current=operation;setDockerAction(operation);
    input.setMessage("");input.setMessageVariant(undefined);
    try{
      const response=await templateRequest<{status:string;containerId:string}>(serverId,id,{
        action:"update",revision:template.revision,templateRevision:template.templateRevision,
      });
      if(response.ok&&response.result?.status==="updated"&&/^[a-f0-9]{64}$/.test(response.result.containerId)&&response.result.containerId!==id){
        input.setMessage("Container updated.");input.setMessageVariant("success");return true;
      }
      const detail=!response.ok&&response.status===409?response.error:"Update outcome could not be confirmed.";
      input.setMessage(detail+" Reload container details before retrying.");input.setMessageVariant("error");return false;
    }finally{
      input.setReloadNonce(current=>current+1);
      dockerActionRef.current=null;setDockerAction(null);
    }
  }
  function runDockerAction(serverId:string,containerId:string,action:DockerAction){
    return submitDockerAction(serverId,containerId,action);
  }
  function runDockerDelete(target:DockerDeleteTarget){
    input.setPendingAction(null);
    return submitDockerAction(target.serverId,target.id,"delete",{name:target.name,state:target.state});
  }
  async function runSetupConnectionTest(): Promise<{ scopes: string[]; missingScopes: string[] } | null> {
    const test = await callApi<ConnectionTestResponse>("/api/servers/test", {
      method: "POST",
      body: JSON.stringify({
        baseUrl: input.serverUrl,
        apiKey: input.apiKey,
        trustSelfSigned: input.trustSelfSigned,
      }),
    });

    if (!test.ok) {
      input.setMessage("Connection test failed.");
      return null;
    }

    input.setScopeInfo(test.scopes);
    input.setMissingScopes(test.missingScopes);
    input.setCanWriteFromServer(Boolean(test.canWrite));
    return { scopes: test.scopes, missingScopes: test.missingScopes };
  }

  async function refreshServerSettingsData() {
    const [serverList, appSettings] = await Promise.all([
      callApi<{ activeServerId: string | null; servers: ServerRecord[] }>("/api/servers"),
      callApi<{ themeMode: "dark" | "light"; accentColor: string }>("/api/settings/app"),
    ]);

    input.setServers(serverList.servers);
    input.setActiveServerId(serverList.activeServerId);
    input.setThemeMode(appSettings.themeMode);
    const activeServerAccent = serverList.servers.find(
      (server) => server.id === serverList.activeServerId,
    )?.accentColor;
    input.setAccentColor(activeServerAccent ?? appSettings.accentColor);
  }

  async function handleSetup() {
    input.setMessage("");
    input.setMessageVariant(undefined);
    input.setIsSavingSetup(true);

    try {
      const test = await runSetupConnectionTest();
      if (!test) {
        return;
      }

      const csrf = getCsrfFromCookie();
      await callApi("/api/servers", {
        method: "POST",
        headers: { "x-csrf-token": csrf ?? "" },
        body: JSON.stringify({
          name: input.serverName,
          baseUrl: input.serverUrl,
          apiKey: input.apiKey,
          trustSelfSigned: input.trustSelfSigned,
          requestedScopes: test.scopes,
        }),
      });

      input.setSetupDone(true);
      input.setAddServerOpen(false);
      input.setMessage("Server setup complete.");
    } catch (error) {
      input.setMessage(error instanceof Error ? error.message : "Setup failed.");
      input.setMessageVariant("error");
    } finally {
      input.setIsSavingSetup(false);
    }
  }

  async function handleTestConnection() {
    if (!input.serverUrl || !input.apiKey) {
      input.setMessage("Fill in server URL and API key first.");
      input.setMessageVariant("error");
      return;
    }

    input.setMessage("");
    input.setMessageVariant(undefined);
    input.setIsTestingSetup(true);

    try {
      const test = await runSetupConnectionTest();
      if (test) {
        input.setMessage("Connection OK.");
        input.setMessageVariant("success");
      }
    } catch (error) {
      input.setMessage(error instanceof Error ? error.message : "Connection test failed.");
      input.setMessageVariant("error");
    } finally {
      input.setIsTestingSetup(false);
    }
  }

  async function runAction() {
    if (!input.pendingAction || input.pendingAction.target==="docker-delete") {
      return;
    }

    const action=input.pendingAction;
    if(action.target==="array"){
      if(arrayRunning.current||action.serverId!==input.activeServerId)return;
      arrayRunning.current=true;setArrayActionRunning(true);
      // The confirmation has now been submitted, so it must not look cancellable.
      input.setPendingAction(null);
    }
    const csrf = getCsrfFromCookie();

    try {
      const endpoint =
        action.target === "docker"
          ? `/api/docker/${action.id}/${action.action}`
          : action.target === "vm"
            ? `/api/vms/${action.id}/${action.action}`
            : `/api/array/${action.action}`;

      await callApi(endpoint, {
        method: "POST",
        headers: { "x-csrf-token": csrf ?? "",...(action.target==="array"?{"x-unraid-server-id":action.serverId}:{}) },
      });

      input.setMessage(`${action.target} ${action.action} requested.`);
      if(action.target==="array")input.setReloadNonce(n=>n+1);
    } catch (error) {
      input.setMessage(error instanceof Error ? error.message : "Action failed.");
      input.setMessageVariant("error");
    } finally {
      if(action.target==="array"){arrayRunning.current=false;setArrayActionRunning(false);}
      else input.setPendingAction(null);
    }
  }

  async function activateServer(id: string) {
    const csrf = getCsrfFromCookie();
    await callApi(`/api/servers/${id}/activate`, {
      method: "POST",
      headers: { "x-csrf-token": csrf ?? "" },
    });

    await refreshServerSettingsData();
    input.setMessage("Active server changed.");
    input.setReloadNonce((current) => current + 1);
  }

  async function renameServerById(id: string) {
    const csrf = getCsrfFromCookie();
    const name = (input.renameInput[id] ?? "").trim();

    await callApi(`/api/servers/${id}`, {
      method: "PUT",
      headers: { "x-csrf-token": csrf ?? "" },
      body: JSON.stringify({ name }),
    });

    await refreshServerSettingsData();
    input.setMessage("Server name updated.");
  }

  async function setServerTrustSelfSigned(id: string, value: boolean) {
    const csrf = getCsrfFromCookie();

    await callApi(`/api/servers/${id}`, {
      method: "PUT",
      headers: { "x-csrf-token": csrf ?? "" },
      body: JSON.stringify({ trustSelfSigned: value }),
    });

    await refreshServerSettingsData();
    if (input.activeServerId === id) {
      input.setTrustSelfSigned(value);
    }

    input.setMessage(`Trust self-signed ${value ? "enabled" : "disabled"} for server.`);
  }

  async function setServerAccentColor(id: string, accentColor: string) {
    const csrf = getCsrfFromCookie();

    await callApi(`/api/servers/${id}`, {
      method: "PUT",
      headers: { "x-csrf-token": csrf ?? "" },
      body: JSON.stringify({ accentColor }),
    });

    await refreshServerSettingsData();
    input.setMessage("Server accent color updated.");
  }

  async function replaceServerApiKey(id: string) {
    const csrf = getCsrfFromCookie();
    const nextApiKey = (input.apiKeyInput[id] ?? "").trim();
    if (!nextApiKey) {
      input.setMessage("Enter a new API key first.");
      input.setMessageVariant("error");
      return;
    }

    try {
      const tested = await callApi<ConnectionTestResponse>(`/api/servers/${id}/test-key`, {
        method: "POST",
        headers: { "x-csrf-token": csrf ?? "" },
        body: JSON.stringify({ apiKey: nextApiKey }),
      });

      await callApi(`/api/servers/${id}`, {
        method: "PUT",
        headers: { "x-csrf-token": csrf ?? "" },
        body: JSON.stringify({ apiKey: nextApiKey }),
      });

      input.setApiKeyInput((current) => ({
        ...current,
        [id]: "",
      }));
      if (input.activeServerId === id) {
        input.onCredentialChanged();
        input.setScopeInfo(tested.scopes);
        input.setMissingScopes(tested.missingScopes);
        input.setCanWriteFromServer(Boolean(tested.canWrite));
      }
      await refreshServerSettingsData();
      input.setMessage("Server API key tested and updated.");
      input.setMessageVariant("success");
    } catch (error) {
      if (isApiAbortError(error) && error.timedOut) {
        input.setMessage("API key test timed out. Try again.");
      } else {
        input.setMessage(error instanceof Error ? error.message : "Unable to update server API key.");
      }
      input.setMessageVariant("error");
    }
  }

  async function removeServer(id: string) {
    const csrf = getCsrfFromCookie();

    await callApi(`/api/servers/${id}`, {
      method: "DELETE",
      headers: { "x-csrf-token": csrf ?? "" },
    });

    await refreshServerSettingsData();
    input.setMessage("Server removed.");
  }

  async function saveAppSettings(nextThemeMode: "dark" | "light", nextAccent: string) {
    const csrf = getCsrfFromCookie();

    await callApi("/api/settings/app", {
      method: "PUT",
      headers: { "x-csrf-token": csrf ?? "" },
      body: JSON.stringify({ themeMode: nextThemeMode, accentColor: nextAccent }),
    });

    input.setThemeMode(nextThemeMode);
    input.setAccentColor(nextAccent);
    input.setMessage("App settings saved.");
  }

  async function archiveNotificationById(notificationId: string) {
    const csrf = getCsrfFromCookie();
    input.setArchivingNotificationId(notificationId);

    try {
      await callApi(`/api/notifications/${encodeURIComponent(notificationId)}/archive`, {
        method: "POST",
        headers: { "x-csrf-token": csrf ?? "", ...(input.activeServerId?{"x-unraid-server-id":input.activeServerId}:{}) },
      });

      input.setMessage("Notification archived.");
      input.setReloadNonce((current) => current + 1);
    } catch (error) {
      input.setMessage(error instanceof Error ? error.message : "Archive failed.");
      input.setMessageVariant("error");
    } finally {
      input.setArchivingNotificationId(null);
    }
  }

  function openAddServerFlow() {
    input.setServerName("");
    input.setServerUrl("");
    input.setApiKey("");
    input.setMessage("");
    input.setMessageVariant(undefined);
    input.setScopeInfo([]);
    input.setMissingScopes([]);
    input.setTrustSelfSigned(true);
    input.setAddServerOpen(true);
    input.setSettingsOpen(false);
  }

  return {
    handleSetup,
    handleTestConnection,
    runAction,
    arrayActionRunning,
    dockerAction,runDockerAction,runDockerDelete,runDockerImageUpdate,
    activateServer,
    renameServerById,
    setServerTrustSelfSigned,
    setServerAccentColor,
    replaceServerApiKey,
    removeServer,
    saveAppSettings,
    archiveNotificationById,
    openAddServerFlow,
  };
}
