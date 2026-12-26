export type Tab = "overview" | "array" | "shares" | "docker" | "vms" | "terminal";

export type DiskLocationGroup = {
  id: string; name: string; columns: number | null; rows: number | null;
  trays: Array<{ tray: number; device: string; model: string; status: string }>;
};

export type NativeDashboard = {
  caseImage: string | null;
  system: { manufacturer: string; model: string; version: string; architecture: string; uefi: boolean | null };
  board: { version: string; memorySlots: number | null; maximumMemory: string };
  cpu: { socket: string; minGhz: number | null; maxGhz: number | null; logicalLoads: Array<number | null>; packagePowerW: number | null; packageTempC: number | null };
  interfaces: Array<{ name: string; description: string; speedMbps: number | null; mtu: number | null; duplex: string; state: string; virtual: boolean|null; primary: boolean|null; ipv4: string[] }> | null;
  gpu: Array<{id:string;vendor:string;type:string;product:string}> | null;
  apiIdentity: string;
  diskLocations: DiskLocationGroup[] | null;
};

export type PhysicalBayLayout = {
  columns: number;
  bays: Array<{id:string;label:string;serial:string}>;
};
export type PhysicalBayLayoutResponse = {
  serverId:string;
  revision:string|null;
  layout:PhysicalBayLayout;
};

export type PhysicalDiskInventory = {
  serverId: string;
  updatedAt: number;
  devices: Array<{ serial: string; path: string; model: string; health: string; temperature: number | null; size: string }>;
};

export type UnassignedDevices = {
  serverId: string;
  source: "plugin" | "api" | "unavailable";
  devices: Array<{path:string;model:string;vendor:string;size:string;interfaceType:string;health:string}>;
};

export type OverviewSection = {
  state: "loading" | "ready" | "stale" | "unavailable";
  updatedAt: number | null;
};
export type OverviewSections = Record<string, OverviewSection>;
export type OverviewSnapshot = {
  overview: Overview | null;
  sections: OverviewSections;
  refreshing: boolean;
};

export type Overview = Partial<{
  sections?: OverviewSections;
  dashboard?: NativeDashboard;
  detailsState?:"loading"|"ready"|"stale"|"unavailable";
  availability?: {cpu?:boolean;memory?:boolean;notifications?:boolean;power?:boolean;accessUrls?:boolean};
  dockerSummary?: {running:number;stopped:number} | null;
  vmSummary?: {running:number;stopped:number} | null;
  cpuPercent: number | null;
  cpuModel: string;
  cpuCores: number | null;
  cpuThreads: number | null;
  cpuSpeedGhz: number | null;
  memoryPercent: number | null;
  memoryUsed: string;
  memoryTotal: string;
  memoryAvailable: string;
  memoryCache: string;
  memoryFree: string;
  serverName: string;
  licenseType: string;
  unraidVersion: string;
  kernelVersion: string;
  osDistro: string;
  osType: string;
  hostname: string;
  motherboard: string;
  uptime: string;
  serverTime: string;
  arrayState: string;
  arrayUsagePercent: number | null;
  arrayUsed: string;
  arrayFree: string;
  arrayTotal: string;
  parity: {
    status: string;
    progress: number | null;
    errors: number | null;
    running: boolean;
  };
  lastParityCheck: {
    date: string;
    duration: string;
    speed: string;
  };
  ups: {
    devices: Array<{
      id: string;
      name: string;
      model: string;
      status: string;
      batteryLevel: number | null;
      estimatedRuntimeSeconds: number | null;
      batteryHealth: string;
      inputVoltage: number | null;
      outputVoltage: number | null;
      loadPercentage: number | null;
    }>;
  };
  unreadNotifications: {
    info: number | null;
    warning: number | null;
    alert: number | null;
    total: number | null;
  };
  accessUrls: Array<{
    type: string;
    name: string;
    ipv4: string;
    ipv6: string;
  }>;
  notifications: Array<{
    id: string;
    type: "info" | "warning" | "alert";
    title: string;
    category: string;
    date: string;
    snippet: string;
  }>;
}>;

export type ArrayData = {
  state: string;
  capacity: {
    used: string;
    free: string;
    total: string;
    usagePercent: number;
  };
  parity: {
    status: string;
    progress: number;
    errors: number;
    running: boolean;
  };
  devices: Array<{
    id: string;
    name?: string;
    device?: string;
    status?: string;
    spinning?: boolean | null;
    usageKnown?: boolean;
    errorsKnown?: boolean;
    role: string;
    diskType: "array" | "pool";
    isParity: boolean;
    pool: string;
    filesystem: string;
    temp: string;
    size: string;
    used: string;
    errors: number;
    free: string;
    usagePercent: number;
  }>;
};

export type DockerOrganizerNode =
  | { type: "folder"; id: string; name: string; iconUrl?: string; source?: "compose"; children: DockerOrganizerNode[] }
  | { type: "container"; containerId: string };

export type DockerData = {
  serverId?: string;
  summary: { running: number; stopped: number };
  organizer?: DockerOrganizerNode[] | null;
  organizerSource?: "native" | "legacy" | "flat";
  organizerRefreshing?: boolean;
  inventoryStale?: boolean;
  containers: Array<{
    id: string;
    name: string;
    image: string;
    iconUrl: string;
    network: string;
    endpoint: string;
    ports: string;
    createdAt: string;
    autoStart: boolean | null;
    stateLabel: string;
    status: "running" | "stopped" | "unknown";
    composeProject?: string;
    updateStatus?: "UP_TO_DATE" | "UPDATE_AVAILABLE" | "REBUILD_READY";
  }>;
};

export type VmsData = {
  summary: {
    running: number;
    stopped: number;
    paused: number;
    other: number;
  };
  vms: Array<{
    id: string;
    name: string;
    status: "running" | "stopped" | "unknown";
    stateLabel: string;
  }>;
};

export type SharesData = {
  shares: Array<{
    id: string;
    name: string;
    allocator: string;
    splitLevel: string;
    size: string;
    used: string;
    free: string;
    cached: string;
    usagePercent: number;
    location: string;
  }>;
};

export type ServerRecord = {
  id: string;
  name: string;
  accentColor: string;
  baseUrl: string;
  trustSelfSigned: boolean;
  createdAt: string;
};

export type DockerAction = "start" | "stop" | "restart";
export type VmAction = "start" | "stop" | "pause" | "resume" | "forceStop" | "reboot" | "reset";
export type ArrayAction = "start" | "stop";

export type DockerDeleteTarget = { target:"docker-delete"; id:string; name:string; state:"RUNNING"|"EXITED"|"PAUSED"; serverId:string; profileKey:string };
export type PendingAction =
  | DockerDeleteTarget
  | { target: "docker"; id: string; action: DockerAction }
  | { target: "vm"; id: string; action: VmAction }
  | { target: "array"; action: ArrayAction; serverId:string; profileKey:string };
