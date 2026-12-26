export type SetupPayload = {
  baseUrl: string;
  apiKey: string;
  name?: string;
  accentColor?: string;
  requestedScopes?: string[];
  trustSelfSigned?: boolean;
};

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

export type OverviewAvailability = {
  cpu?: boolean; memory?: boolean; notifications?: boolean; power?: boolean; accessUrls?: boolean;
};

export type OverviewResponse = {
  dashboard?: NativeDashboard;
  availability?: OverviewAvailability;
  dockerSummary?: {running:number;stopped:number} | null;
  vmSummary?: {running:number;stopped:number} | null;
  cpuPercent: number;
  cpuModel: string;
  cpuCores: number;
  cpuThreads: number;
  cpuSpeedGhz: number;
  memoryPercent: number;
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
  arrayUsagePercent: number;
  arrayUsed: string;
  arrayFree: string;
  arrayTotal: string;
  parity: {
    status: string;
    progress: number;
    errors: number;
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
      batteryLevel: number;
      estimatedRuntimeSeconds: number;
      batteryHealth: string;
      inputVoltage: number;
      outputVoltage: number;
      loadPercentage: number;
    }>;
  };
  unreadNotifications: {
    info: number;
    warning: number;
    alert: number;
    total: number;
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
};

export type ArrayResponse = {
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
  | { type: "folder"; id: string; name: string; iconUrl?: string; children: DockerOrganizerNode[] }
  | { type: "container"; containerId: string };

export type DockerResponse = {
  serverId?: string;
  summary: { running: number; stopped: number };
  organizer?: DockerOrganizerNode[] | null;
  organizerSource?: "native" | "legacy" | "flat";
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

export type VmsResponse = {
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

export type SharesResponse = {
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
