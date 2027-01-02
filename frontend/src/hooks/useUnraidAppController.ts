import { useEffect, useLayoutEffect, useMemo, useState, type CSSProperties } from "react";
import { hasLikelyWriteScopes, toManagementAccessUrl } from "../lib/ui";
import type {
  ArrayData,
  DockerData,
  Overview,
  PendingAction,
  ServerRecord,
  SharesData,
  VmsData,
} from "../types";
import {usePageRoute} from "./usePageRoute";
import { useUnraidActions } from "./useUnraidActions";
import { useUnraidPolling, type DataState } from "./useUnraidPolling";

const DEFAULT_ACCENT_COLOR = "#ea580c";

export function useUnraidAppController() {
  const [updateIntervalMs, setUpdateIntervalMs] = useState<number>(() => {
    if (typeof window === "undefined") {
      return 5000;
    }
    const saved = window.localStorage.getItem("unraid-pwa-update-interval-ms");
    const parsed = Number(saved);
    if (!Number.isFinite(parsed)) {
      return 5000;
    }
    return Math.min(30000, Math.max(2000, Math.round(parsed)));
  });

  const [tab, setTab] = usePageRoute();
  const [serverUrl, setServerUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [trustSelfSigned, setTrustSelfSigned] = useState(true);
  const [serverName, setServerName] = useState("");
  const [setupDone, setSetupDone] = useState(false);
  const [configurationKnown, setConfigurationKnown] = useState(false);
  // A newly opened installed shell may already be offline; the offline event
  // will not fire again just because the document was reloaded. A successful
  // live configuration probe still overrides the browser network hint.
  const [offline, setOffline] = useState(() => typeof navigator !== "undefined" && !navigator.onLine);
  const [dataState,setDataState]=useState<DataState>("loading");
  const [dataProfileKey,setDataProfileKey]=useState<string|null>(null);
  const [credentialEpoch,setCredentialEpoch]=useState(0);
  const [isSavingSetup, setIsSavingSetup] = useState(false);
  const [isTestingSetup, setIsTestingSetup] = useState(false);

  const [overviewValue, setOverview] = useState<Overview | null>(null);
  const [arrayValue, setArrayData] = useState<ArrayData | null>(null);
  const [sharesValue, setSharesData] = useState<SharesData | null>(null);
  const [dockerValue, setDocker] = useState<DockerData | null>(null);
  const [vmsValue, setVmsData] = useState<VmsData | null>(null);

  const [message, setMessage] = useState("");
  const [messageVariant, setMessageVariant] = useState<"success" | "error" | undefined>(
    undefined,
  );

  const [scopeInfo, setScopeInfo] = useState<string[]>([]);
  const [missingScopes, setMissingScopes] = useState<string[]>([]);
  const [canWriteFromServer, setCanWriteFromServer] = useState(false);
  const [activeServerId, setActiveServerId] = useState<string | null>(null);
  const [servers, setServers] = useState<ServerRecord[]>([]);
  const [expandedCoresFor, setExpandedCoresFor] = useState<string | null>(null);
  const coresExpanded = tab === "overview" && activeServerId !== null && expandedCoresFor === activeServerId;

  const [themeMode, setThemeMode] = useState<"dark" | "light">("dark");
  const [accentColor, setAccentColor] = useState(DEFAULT_ACCENT_COLOR);
  const [renameInput, setRenameInput] = useState<Record<string, string>>({});
  const [apiKeyInput, setApiKeyInput] = useState<Record<string, string>>({});
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [archivingNotificationId, setArchivingNotificationId] = useState<string | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addServerOpen, setAddServerOpen] = useState(false);
  const [dockerSearch, setDockerSearch] = useState("");
  const [vmSearch, setVmSearch] = useState("");
  const [dockerInfoOpenId, setDockerInfoOpenId] = useState<string | null>(null);
  const [vmInfoOpenId, setVmInfoOpenId] = useState<string | null>(null);
  // Back/Forward and normal page navigation must not resurrect an action
  // confirmation or dialog scoped to the previous page.
  useLayoutEffect(()=>{
    setDockerInfoOpenId(null);
    setVmInfoOpenId(null);
    setPendingAction(null);
  },[tab]);

  const activeServer = useMemo(
    () => servers.find((server) => server.id === activeServerId) ?? null,
    [servers, activeServerId],
  );
  // A changed endpoint or authorization is not the same telemetry scope.
  // This key is in-memory only and includes no credentials.
  const profileKey=activeServerId===null?null:JSON.stringify([
    activeServerId,activeServer?.baseUrl??serverUrl,activeServer?.trustSelfSigned??trustSelfSigned,
    [...scopeInfo].sort(),canWriteFromServer,credentialEpoch,
  ]);
  const sameProfile=dataProfileKey===profileKey;
  const overview=sameProfile?overviewValue:null;
  const arrayData=sameProfile?arrayValue:null;
  const sharesData=sameProfile?sharesValue:null;
  const docker=sameProfile?dockerValue:null;
  const vmsData=sameProfile?vmsValue:null;

  useUnraidPolling({
    tab,activeServerId,profileKey,setupDone,offline,updateIntervalMs,coresExpanded,
    reloadNonce,
    setSetupDone,
    setConfigurationKnown,
    setOffline,
    setDataState,setDataProfileKey,
    setScopeInfo,
    setCanWriteFromServer,
    setServerUrl,
    setServerName,
    setTrustSelfSigned,
    setServers,
    setActiveServerId,
    setThemeMode,
    setAccentColor,
    setOverview,
    setArrayData,
    setSharesData,
    setDocker,
    setVmsData,
  });

  const actions = useUnraidActions({
    serverName,
    serverUrl,
    apiKey,
    trustSelfSigned,
    renameInput,
    apiKeyInput,
    activeServerId,
    pendingAction,
    setMessage,
    setMessageVariant,
    setIsSavingSetup,
    setIsTestingSetup,
    setScopeInfo,
    setMissingScopes,
    setCanWriteFromServer,
    setSetupDone,
    setServers,
    setActiveServerId,
    setThemeMode,
    setAccentColor,
    setTrustSelfSigned,
    setReloadNonce,
    onCredentialChanged:()=>setCredentialEpoch(epoch=>epoch+1),
    setPendingAction,
    setArchivingNotificationId,
    setServerName,
    setServerUrl,
    setApiKey,
    setApiKeyInput,
    setAddServerOpen,
    setSettingsOpen,
  });

  useEffect(() => {
    window.localStorage.setItem("unraid-pwa-update-interval-ms", String(updateIntervalMs));
  }, [updateIntervalMs]);

  useEffect(() => {
    if (!message) {
      return;
    }

    const timer = window.setTimeout(() => {
      setMessage("");
      setMessageVariant(undefined);
    }, 4000);

    return () => {
      window.clearTimeout(timer);
    };
  }, [message]);

  const filteredVms = useMemo(() => {
    const vms = vmsData?.vms ?? [];
    const query = vmSearch.trim().toLowerCase();
    if (!query) {
      return vms;
    }

    return vms.filter((vm) => [vm.name, vm.stateLabel, vm.status].join(" ").toLowerCase().includes(query));
  }, [vmsData, vmSearch]);

  const canWriteControls = useMemo(() => {
    if (canWriteFromServer) {
      return true;
    }
    return hasLikelyWriteScopes(scopeInfo);
  }, [canWriteFromServer, scopeInfo]);

  const selectedDocker = useMemo(
    () => (docker?.containers ?? []).find((container) => container.id === dockerInfoOpenId) ?? null,
    [docker, dockerInfoOpenId],
  );

  const selectedVm = useMemo(
    () => (vmsData?.vms ?? []).find((vm) => vm.id === vmInfoOpenId) ?? null,
    [vmsData, vmInfoOpenId],
  );

  const headerServerName = activeServer?.name || overview?.serverName || serverName || "Unraid";
  const managementAccessUrl = useMemo(() => toManagementAccessUrl(serverUrl), [serverUrl]);

  const accentRgb = useMemo(() => {
    const normalized = accentColor.trim();
    const hex = /^#([0-9a-f]{6})$/i.exec(normalized);
    if (!hex) {
      return "234, 88, 12";
    }

    const value = hex[1];
    const r = Number.parseInt(value.slice(0, 2), 16);
    const g = Number.parseInt(value.slice(2, 4), 16);
    const b = Number.parseInt(value.slice(4, 6), 16);
    return `${r}, ${g}, ${b}`;
  }, [accentColor]);

  const appStyle = useMemo(
    () =>
      ({
        "--accent-rgb": accentRgb,
      }) as CSSProperties,
    [accentRgb],
  );

  return {
    tab,
    setTab,
    setupDone,
    configurationKnown,
    offline,
    isLoading:dataState==="loading",
    dataState,
    refreshData:()=>setReloadNonce(n=>n+1),
    overview,
    coresExpanded,
    setCoresExpanded:(open:boolean)=>setExpandedCoresFor(open?activeServerId:null),
    arrayData,
    sharesData,
    docker,
    vmsData,
    message,
    messageVariant,
    scopeInfo,
    missingScopes,
    canWriteFromServer,
    activeServerId,
    profileKey,
    servers,
    themeMode,
    accentColor,
    renameInput,
    setRenameInput,
    apiKeyInput,
    setApiKeyInput,
    pendingAction,
    setPendingAction,
    archivingNotificationId,
    settingsOpen,
    setSettingsOpen,
    addServerOpen,
    setAddServerOpen,
    dockerSearch,
    setDockerSearch,
    vmSearch,
    setVmSearch,
    updateIntervalMs,
    setUpdateIntervalMs,
    dockerInfoOpenId,
    setDockerInfoOpenId,
    vmInfoOpenId,
    setVmInfoOpenId,
    serverName,
    setServerName,
    serverUrl,
    setServerUrl,
    apiKey,
    setApiKey,
    trustSelfSigned,
    setTrustSelfSigned,
    isSavingSetup,
    isTestingSetup,
    filteredVms,
    canWriteControls,
    activeServer,
    selectedDocker,
    selectedVm,
    headerServerName,
    managementAccessUrl,
    appStyle,
    ...actions,
  };
}
