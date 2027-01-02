import http, { type IncomingHttpHeaders } from "node:http";
import { createHash } from "node:crypto";
import https from "node:https";
import { loadServer, type StoredServer } from "./secretStore.js";
import type {
  ArrayResponse,
  DockerResponse,
  SharesResponse,
  VmsResponse,
  UnassignedDevices,
  PhysicalDiskInventory,
} from "../types/api.js";
import { mapArray, mapDocker, mapVms } from "./mappers.js";
import { fetchOwnerFolderView,readOwnerFolderView,cachedOwnerFolderView } from "./ownerFolderView.js";
import { applyLegacyFolders,withLegacyFolderView } from "./legacyFolderView.js";
import { notifyTelemetryChange } from "./telemetryEvents.js";
import { readUnassignedDevices,mapUnassigned,mapPhysicalInventory } from "./nativeDashboard.js";

type GqlPayload<T> = { data?: T; errors?: Array<{ message: string }> };
type RawResponse = { statusCode: number; headers: IncomingHttpHeaders; body: Buffer };

/**
 * Unraid API uses AuthAction: CREATE_ANY, READ_ANY, UPDATE_ANY, DELETE_ANY (and _OWN variants).
 * No "write" scope; write = create/update/delete. Resources: ARRAY, DOCKER, VMS, INFO, etc.
 */
/** Scopes we suggest in the UI when reporting "missing recommended". */
const RECOMMENDED_READ_LABELS = ["read:monitoring", "read:docker", "read:vms", "read:array"];
/** For each label, patterns that mean the user already has that read access (Unraid or legacy). */
const SATISFIES_READ: Record<string, string[]> = {
  "read:monitoring": ["read:monitoring", "monitoring", "info", "read_any", "read_own"],
  "read:docker": ["read:docker", "docker", "read_any", "read_own"],
  "read:vms": ["read:vms", "vms", "read_any", "read_own"],
  "read:array": ["read:array", "array", "read_any", "read_own"],
};
/** Unraid may return only read:monitoring/info for keys with full read; treat as all read satisfied. */
const IMPLIES_FULL_READ = ["read:monitoring", "monitoring", "info", "read_any", "read_own"];
/** Unraid write = create/update/delete actions (AuthAction). Also accept legacy "write" and "admin". */
const UNRAID_WRITE_ACTIONS = ["create_any", "create_own", "update_any", "update_own", "delete_any", "delete_own"];
const REQUEST_TIMEOUT_MS = 15_000;
const strictHttpsAgent = new https.Agent({ keepAlive: true, rejectUnauthorized: true });
const insecureHttpsAgent = new https.Agent({ keepAlive: true, rejectUnauthorized: false });

function shouldAllowSelfSigned(trustSelfSigned: boolean | undefined): boolean {
  if (typeof trustSelfSigned === "boolean") {
    return trustSelfSigned;
  }
  return (process.env.UNRAID_BFF_ALLOW_SELF_SIGNED ?? "true") === "true";
}

function readHeader(headers: IncomingHttpHeaders, headerName: string): string | null {
  const value = headers[headerName.toLowerCase()];
  if (Array.isArray(value)) {
    return value.join(",");
  }
  return typeof value === "string" ? value : null;
}

function requestRaw(input: {
  url: string;
  method: "GET" | "POST";
  trustSelfSigned: boolean | undefined;
  headers?: Record<string, string>;
  body?: string;
}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(input.url);
    const isHttps = parsed.protocol === "https:";
    const transport = isHttps ? https : http;
    const request = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method: input.method,
        headers: input.headers,
        agent: isHttps
          ? shouldAllowSelfSigned(input.trustSelfSigned)
            ? insecureHttpsAgent
            : strictHttpsAgent
          : undefined,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        response.on("end", () => {
          resolve({
            statusCode: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );

    request.setTimeout(REQUEST_TIMEOUT_MS, () => {
      request.destroy(new Error("Request timeout"));
    });
    request.on("error", reject);

    if (input.body) {
      request.write(input.body);
    }
    request.end();
  });
}

async function requestGraphql<T>(
  baseUrl: string,
  apiKey: string,
  trustSelfSigned: boolean | undefined,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<{ data: T; headers: IncomingHttpHeaders }> {
  let response: RawResponse;
  try {
    response = await requestRaw({
      url: `${baseUrl.replace(/\/$/, "")}/graphql`,
      method: "POST",
      trustSelfSigned,
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({ query, variables }),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unknown request error";
    throw new Error(`Unable to reach Unraid GraphQL endpoint: ${reason}`);
  }

  const payload = (() => {
    try {
      return JSON.parse(response.body.toString("utf8") || "{}") as GqlPayload<T>;
    } catch {
      return {} as GqlPayload<T>;
    }
  })();
  if (response.statusCode < 200 || response.statusCode >= 300) {
    const detail = payload.errors?.map((item) => item.message).filter(Boolean).join(" | ");
    throw new Error(
      detail
        ? `Unraid request failed: ${response.statusCode} (${detail})`
        : `Unraid request failed: ${response.statusCode}`,
    );
  }
  if (payload.errors?.length) {
    throw new Error(payload.errors[0].message);
  }

  if (!payload.data) {
    throw new Error("No data returned by Unraid GraphQL API.");
  }

  return { data: payload.data, headers: response.headers };
}

async function requestBinary(
  apiKey: string,
  trustSelfSigned: boolean | undefined,
  url: string,
): Promise<{ data: Buffer; contentType: string } | null> {
  try {
    const response = await requestRaw({
      url,
      method: "GET",
      trustSelfSigned,
      headers: {
        "x-api-key": apiKey,
      },
    });
    if (response.statusCode < 200 || response.statusCode >= 300) {
      return null;
    }
    const contentType = readHeader(response.headers, "content-type") ?? "application/octet-stream";
    if (!contentType.toLowerCase().startsWith("image/")) {
      return null;
    }
    return { data: response.body, contentType };
  } catch {
    return null;
  }
}

// Scope in-memory results to the actual configured connection, including key rotation.
// Never log the raw connection configuration or fingerprint.
export function nativeProfileFingerprint(server:StoredServer):string {
  return createHash("sha256").update(JSON.stringify([server.id,server.baseUrl,server.apiKey,server.trustSelfSigned,server.scopes])).digest("hex");
}

type NativeLane = {tail:Promise<unknown>;reads:Map<string,Promise<unknown>>};
const nativeLanes = new Map<string, NativeLane>();

// A write can be a single request or a compound validation/write operation.
// In either case the entire operation occupies one dynamic native lane slot;
// reads queued afterwards cannot coalesce with a pre-write read.
function enqueueNative<T>(server:StoredServer,optionalRead:boolean,readKey:string|undefined,run:()=>Promise<T>):Promise<T> {
  const laneKey=server.id+(optionalRead?":optional":":dynamic");
  const lane=nativeLanes.get(laneKey)??{tail:Promise.resolve(),reads:new Map<string,Promise<unknown>>()};
  nativeLanes.set(laneKey,lane);
  if(readKey===undefined){
    lane.reads.clear();
  }else{
    const existing=lane.reads.get(readKey);
    if(existing)return existing as Promise<T>;
  }

  const result=lane.tail.then(run);
  if(readKey!==undefined)lane.reads.set(readKey,result);
  lane.tail=result.catch(()=>undefined);
  void result.finally(()=>{
    if(readKey!==undefined&&lane.reads.get(readKey)===result)lane.reads.delete(readKey);
    const tail=lane.tail;
    void tail.then(()=>{if(lane.tail===tail&&!lane.reads.size&&nativeLanes.get(laneKey)===lane)nativeLanes.delete(laneKey);});
  }).catch(()=>undefined);
  return result;
}

// Only call directly while occupying a native lane slot.
async function requestNativeGraphql<T>(server:StoredServer,query:string,variables:Record<string,unknown>):Promise<T> {
  const operation=query.match(/^\s*(?:query|mutation)\s+([A-Za-z_][A-Za-z_0-9]*)/)?.[1]??"anonymous";
  const started=performance.now();let outcome="ok";
  try {
    const {data}=await requestGraphql<T>(server.baseUrl,server.apiKey,server.trustSelfSigned,query,variables);
    return data;
  }catch(error){
    outcome=isSchemaCompatibilityError(error)?"schema-incompatible":"failed";
    throw error;
  }finally{
    // Code-defined operation names, including variant names, and no data,
    // variables, credentials, hostnames or raw upstream error strings.
    console.info("Native GraphQL",operation,Math.round(performance.now()-started)+"ms",outcome);
  }
}

export async function gqlRequest<T>(query: string, variables: Record<string, unknown> = {}, selectedServer?: StoredServer,optionalRead=false): Promise<T> {
  const server = selectedServer ?? await loadServer();
  if (!server) throw new Error("Server not configured yet.");

  // All callers using the same profile share one native transport lane, not
  // just one browser tab. Coalesce identical reads, never mutations.
  const isRead=/^\s*query\b/.test(query);
  if(optionalRead&&!isRead)throw Error("Optional native lane is read-only");
  const readKey=isRead?JSON.stringify([nativeProfileFingerprint(server),query,variables]):undefined;
  return enqueueNative(server,optionalRead,readKey,()=>requestNativeGraphql<T>(server,query,variables));
}

function readScopesFromHeaders(headers: IncomingHttpHeaders): string[] {
  const headerValue =
    readHeader(headers, "x-unraid-scopes") ??
    readHeader(headers, "x-api-scopes") ??
    readHeader(headers, "x-scopes");
  if (!headerValue) {
    return [];
  }
  return headerValue
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function dedupe(values: string[]): string[] {
  return Array.from(new Set(values));
}

function formatKilobytesToHuman(value: unknown): string {
  const kb = Number(value ?? 0);
  if (!Number.isFinite(kb) || kb <= 0) {
    return "-";
  }
  const bytes = kb * 1024;
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let current = bytes;
  let unitIndex = 0;
  while (current >= 1024 && unitIndex < units.length - 1) {
    current /= 1024;
    unitIndex += 1;
  }
  const rounded = current >= 100 ? current.toFixed(0) : current.toFixed(1);
  return `${rounded} ${units[unitIndex]}`;
}

function matchMissingScopes(granted: string[]): string[] {
  const lower = granted.map((scope) => scope.toLowerCase());
  const hasFullReadHint = lower.some((s) => IMPLIES_FULL_READ.some((p) => s.includes(p)));
  if (hasFullReadHint) {
    return [];
  }
  return RECOMMENDED_READ_LABELS.filter((label) => {
    const patterns = SATISFIES_READ[label];
    return !patterns.some((p) => lower.some((s) => s.includes(p)));
  });
}

export async function testConnection(
  baseUrl: string,
  apiKey: string,
  trustSelfSigned?: boolean,
): Promise<{ ok: boolean; scopes: string[]; missingScopes: string[]; canWrite: boolean }> {
  const { headers } = await requestGraphql<unknown>(
    baseUrl,
    apiKey,
    trustSelfSigned,
    "query Ping { __typename }",
  );
  const scopeHints = readScopesFromHeaders(headers);
  const scopes = dedupe(scopeHints.length > 0 ? scopeHints : ["read:monitoring"]);
  const missingScopes = matchMissingScopes(scopes);
  return {
    ok: true,
    scopes,
    missingScopes,
    canWrite: hasWriteScopes(scopes),
  };
}

export async function resolveServerName(
  baseUrl: string,
  apiKey: string,
  trustSelfSigned?: boolean,
): Promise<string | null> {
  try {
    const { data } = await requestGraphql<{
      vars?: { name?: string };
      info?: { os?: { hostname?: string } };
    }>(
      baseUrl,
      apiKey,
      trustSelfSigned,
      "query ResolveServerName { vars { name } info { os { hostname } } }",
    );
    const directName = data.vars?.name?.trim();
    if (directName) {
      return directName;
    }
    const hostname = data.info?.os?.hostname?.trim();
    if (hostname) {
      return hostname;
    }
    return null;
  } catch {
    return null;
  }
}

// Retry a query variant only when the upstream schema rejects it. Transport,
// auth, server, and resolver failures are real failures, not evidence of an old API.
export function isSchemaCompatibilityError(error: unknown): boolean {
  return error instanceof Error && /Cannot query field|Unknown argument|Unknown type|Unknown field|must have a selection of subfields|must not have a selection|is not defined by type/i.test(error.message);
}

const arrayQueryVariants=[
  "query Array { array { state capacity { kilobytes { used free total } } parityCheckStatus { status progress errors running } parities { id name device type status isSpinning fsType temp size fsUsed fsFree numErrors } disks { id name device type status isSpinning fsType temp size fsUsed fsFree numErrors } caches { id name device type status isSpinning fsType temp size fsUsed fsFree numErrors } } }",
  "query ArrayLegacy { array { state capacity { kilobytes { used free total } } parityCheckStatus { status progress errors running } parities { id name device type fsType temp size fsUsed fsFree numErrors } disks { id name device type fsType temp size fsUsed fsFree numErrors } caches { id name device type fsType temp size fsUsed fsFree numErrors } } }",
  "query ArrayFallback { array { state capacity { kilobytes { used free total } } parityCheckStatus { status progress errors running } disks { id name fsType temp size fsUsed fsFree numErrors } caches { id name fsType temp size fsUsed fsFree numErrors } } }",
];
const arrayCompatibility=new Map<string,{fingerprint:string;variant:number}>();
export async function fetchArray(selected?:StoredServer): Promise<ArrayResponse> {
  const server=selected??await loadServer();
  if(!server)throw Error("Server not configured yet.");
  const fingerprint=nativeProfileFingerprint(server),known=arrayCompatibility.get(server.id);
  const initial=known?.fingerprint===fingerprint?known.variant:0;
  for(let index=initial;index<arrayQueryVariants.length;index++){
    try{
      const data=await gqlRequest<unknown>(arrayQueryVariants[index],{},server);
      arrayCompatibility.set(server.id,{fingerprint,variant:index});
      return mapArray(data);
    }catch(error){
      if(!isSchemaCompatibilityError(error)||index===arrayQueryVariants.length-1)throw error;
    }
  }
  throw Error("Array schema unavailable.");
}

export async function fetchUnassigned(expectedServerId: string): Promise<UnassignedDevices> {
  const server=await loadServer();
  if (!server || server.id !== expectedServerId) throw new Error("Active server changed; reopen Storage.");
  const plugin=await readUnassignedDevices(server.id);
  const query=plugin!==null
    ? "query UnassignedDeviceInventory { disks { device name vendor size interfaceType smartStatus } }"
    : "query UnassignedAssignableDisks { assignableDisks { device name vendor size interfaceType smartStatus } }";
  const data=await gqlRequest<unknown>(query,{},server,true).catch(()=>null);
  return mapUnassigned(server.id,data,plugin);
}

// Explicit physical-map opt-in only. Shared native optional lane ensures this
// resolver cannot delay normal Array telemetry, and simultaneous reads coalesce.
export async function fetchPhysicalDiskInventory(expectedServerId: string): Promise<PhysicalDiskInventory> {
  const server=await loadServer();
  if (!server || server.id !== expectedServerId) throw new Error("Active server changed.");
  const raw=await gqlRequest<unknown>("query PhysicalDiskInventory { disks { serialNum device name smartStatus temperature size } }",{},server,true);
  const current=await loadServer();
  if(!current||nativeProfileFingerprint(current)!==nativeProfileFingerprint(server))throw Error("Active server changed.");
  return mapPhysicalInventory(server.id,raw);
}

// Scope every read to the selected profile and exact native container ID.
export async function fetchDockerLogs(expectedServerId: string, id: string) {
  const server = await loadServer();
  if (!server || server.id !== expectedServerId) throw new Error("Active server changed.");
  const data = await gqlRequest<{docker?: {logs?: unknown}}>(
    "query DockerLogs($id: PrefixedID!, $tail: Int) { docker { logs(id: $id, tail: $tail) { containerId lines { timestamp message } cursor } } }",
    { id, tail: 500 }, server,
  );
  // The bounded recent window avoids unbounded memory and transport consumption
  // on noisy production containers. Never cache or persist its contents.
  const result = validateDockerLogs(id, data.docker?.logs);
  const current = await loadServer();
  if (!current || current.id !== server.id || current.baseUrl !== server.baseUrl || current.apiKey !== server.apiKey) {
    throw new Error("Active server changed.");
  }
  return result;
}

export function validateDockerLogs(id: string, value: unknown): {containerId:string;lines:{timestamp:string|null;message:string}[]} {
  if (!value || typeof value !== "object") throw new Error("Logs unavailable.");
  const result = value as {containerId?:unknown;lines?:unknown};
  if (result.containerId !== id || !Array.isArray(result.lines)) throw new Error("Log identity mismatch.");
  const lines = result.lines.map((line:unknown) => {
    if (!line || typeof line !== "object") throw new Error("Invalid log line.");
    const {timestamp, message} = line as {timestamp?:unknown;message?:unknown};
    if (typeof message !== "string" || (timestamp != null && typeof timestamp !== "string")) throw new Error("Invalid log line.");
    return {timestamp:typeof timestamp === "string" ? timestamp : null,message};
  });
  return {containerId:id,lines};
}

// Docker inventory and optional grouping have distinct lifetimes. The native
// organizer contains layout metadata, not the changing running/stopped state.
const DOCKER_ORGANIZER_INTERVAL=30_000; // same as dashboard detail refresh cadence
const DOCKER_ICON_CACHE_INTERVAL=300_000; // existing browser icon cache lifetime
const DOCKER_QUERIES=[
  "query Docker { docker { containers { id names image iconUrl webUiUrl labels status state created autoStart hostConfig { networkMode } ports { privatePort publicPort type } } } }",
  "query Docker { docker { containers { id names image iconUrl labels status state created autoStart hostConfig { networkMode } ports { privatePort publicPort type } } } }",
  "query Docker { docker { containers { id names image webUiUrl labels status state created autoStart hostConfig { networkMode } ports { privatePort publicPort type } } } }",
  "query Docker { docker { containers { id names image labels status state created autoStart hostConfig { networkMode } ports { privatePort publicPort type } } } }",
] as const;
type IconMetadata=Pick<DockerResponse["containers"][number],"name"|"image"|"iconUrl">;
type IconResult={data:Buffer;contentType:string}|null;
type IconEntry={metadata:string;expires:number;promise:Promise<IconResult>};
type DockerCache={
  fingerprint:string; variant:number|null; raw:unknown; rawPending:Promise<unknown>|null;
  mapped:DockerResponse|null; updatedAt:number|null; retryAt:number; failures:number; failed:boolean; refreshing:boolean;
  organizer:unknown; organizerAttemptedAt:number|null; organizerRetryAt:number; organizerPending:Promise<unknown>|null; organizerMapping:boolean;
  updateRows:Map<string,{name:string;image:string;status:NonNullable<DockerResponse["containers"][number]["updateStatus"]>}>;
  updateSampleAt:number;updateRetryAt:number;updatePending:boolean;
  iconRows:Map<string,IconMetadata>; icons:Map<string,IconEntry>;
};
const dockerCaches=new Map<string,DockerCache>();
function dockerCache(server:StoredServer):DockerCache{
  const fingerprint=nativeProfileFingerprint(server);
  const prior=dockerCaches.get(server.id);
  if(prior?.fingerprint===fingerprint)return prior;
  const state:DockerCache={fingerprint,variant:null,raw:null,rawPending:null,mapped:null,updatedAt:null,retryAt:0,failures:0,failed:false,refreshing:false,
    organizer:null,organizerAttemptedAt:null,organizerRetryAt:0,organizerPending:null,organizerMapping:false,updateRows:new Map(),updateSampleAt:0,updateRetryAt:0,updatePending:false,iconRows:new Map(),icons:new Map()};
  dockerCaches.set(server.id,state);return state;
}
function readDockerRaw(server:StoredServer,state:DockerCache):Promise<unknown>{
  if(state.rawPending)return state.rawPending;
  const run=async()=>{
    const all=DOCKER_QUERIES.map((_,i)=>i);
    const variants=state.variant===null?all:[state.variant,...all.filter(i=>i!==state.variant)];
    let lastError:unknown;
    for(const index of variants){
      try{
        const raw=await gqlRequest<unknown>(DOCKER_QUERIES[index],{},server);
        const data=raw as {docker?:{containers?:unknown}};
        if(!Array.isArray(data?.docker?.containers))throw Error("Docker inventory unavailable");
        state.variant=index;
        return raw;
      }catch(error){
        if(!isSchemaCompatibilityError(error))throw error;
        state.variant=null;lastError=error;
      }
    }
    throw lastError instanceof Error?lastError:Error("Docker query failed");
  };
  const pending=run();
  state.rawPending=pending;
  void pending.finally(()=>{if(state.rawPending===pending)state.rawPending=null;}).catch(()=>undefined);
  return pending;
}
function readDockerOrganizer(server:StoredServer,state:DockerCache):Promise<unknown>{
  if(state.organizerPending)return state.organizerPending;
  state.organizerAttemptedAt=Date.now();
  const pending=gqlRequest<{docker?:{organizer?:unknown}}>(
    "query DockerOrganizer { docker { organizer { views { id rootId flatEntries { id type name parentId position meta { id names } } } } } }",{},server,true,
  ).then(data=>data.docker?.organizer??null).catch(()=>undefined);
  state.organizerPending=pending;
  void pending.then(value=>{if(value!==undefined){state.organizer=value;state.organizerRetryAt=0;}else{state.organizerRetryAt=Date.now()+300_000;}}).finally(()=>{if(state.organizerPending===pending)state.organizerPending=null;});
  return pending;
}
async function groupDocker(server:StoredServer,raw:unknown,organizer:unknown){
  return {...await withLegacyFolderView(mapDocker(raw,organizer),raw,server.id),serverId:server.id};
}
function rememberIcons(state:DockerCache,mapped:DockerResponse){
  const rows=new Map(mapped.containers.map(c=>[c.id,{name:c.name,image:c.image,iconUrl:c.iconUrl}]));
  for(const [id,entry] of state.icons)if(!rows.has(id)||entry.metadata!==JSON.stringify(rows.get(id)))state.icons.delete(id);
  state.iconRows=rows;
}
function refreshDockerUpdates(server:StoredServer,state:DockerCache,mapped:DockerResponse){
  const now=Date.now();
  if(state.updatePending||now<state.updateRetryAt||now-state.updateSampleAt<DOCKER_ORGANIZER_INTERVAL)return;
  state.updatePending=true;
  const query="query DockerUpdateStatuses { docker { containerUpdateStatuses { name updateStatus } } }";
  void gqlRequest<{docker?:{containerUpdateStatuses?:unknown}}>(query,{},server,true).then(data=>{
    const rows=data.docker?.containerUpdateStatuses;
    if(!Array.isArray(rows))throw Error("Docker update status unavailable");
    if(dockerCaches.get(server.id)!==state)return;
    const matches=new Map<string,unknown>();
    for(const row of rows){
      if(typeof row?.name!=="string")continue;
      const name=row.name.replace(/^\//,"");
      matches.set(name,matches.has(name)?null:row.updateStatus);
    }
    const entries:typeof state.updateRows=new Map();
    for(const container of mapped.containers){
      const status=matches.get(container.name);
      if(status==="UP_TO_DATE"||status==="UPDATE_AVAILABLE"||status==="REBUILD_READY")
        entries.set(container.id,{name:container.name,image:container.image,status});
    }
    state.updateRows=entries;state.updateSampleAt=Date.now();state.updateRetryAt=0;
  }).catch(()=>{state.updateRows.clear();state.updateRetryAt=Date.now()+300_000;}).finally(()=>{
    state.updatePending=false;notifyTelemetryChange(server.id);
  });
}
function projectDockerUpdates(state:DockerCache,mapped:DockerResponse|null,stale:boolean,now:number){
  if(!mapped||stale||now-state.updateSampleAt>DOCKER_ORGANIZER_INTERVAL+REQUEST_TIMEOUT_MS)return mapped;
  return {...mapped,containers:mapped.containers.map(container=>{
    const row=state.updateRows.get(container.id);
    return row&&row.name===container.name&&row.image===container.image?{...container,updateStatus:row.status}:container;
  })};
}
async function refreshDocker(server:StoredServer,state:DockerCache,interval:number){
  try{
    const raw=await readDockerRaw(server,state);
    const mapped=await groupDocker(server,raw,state.organizer);
    if(dockerCaches.get(server.id)!==state)return;
    state.raw=raw;state.mapped=mapped;state.updatedAt=Date.now();state.failed=false;state.failures=0;state.retryAt=0;
    rememberIcons(state,mapped);notifyTelemetryChange(server.id);
    // Publish the inventory immediately. Native grouping runs independently
    // on the optional lane; even a gated resolver cannot stop new row samples.
    if(!state.organizerPending&&!state.organizerMapping&&Date.now()>=state.organizerRetryAt&&(state.organizerAttemptedAt===null||Date.now()-state.organizerAttemptedAt>=DOCKER_ORGANIZER_INTERVAL)){
      state.organizerMapping=true;void readDockerOrganizer(server,state).then(async organizer=>{
        if(dockerCaches.get(server.id)!==state||state.raw===null)return;
        const latest=state.raw;
        const grouped=await groupDocker(server,latest,organizer===undefined?state.organizer:organizer);
        if(dockerCaches.get(server.id)===state&&state.raw===latest)state.mapped=grouped;
      }).catch(()=>undefined).finally(()=>{state.organizerMapping=false;notifyTelemetryChange(server.id);});
    }
    refreshDockerUpdates(server,state,mapped);
  }catch{state.failed=true;state.failures++;state.retryAt=Date.now()+Math.min(60_000,interval*2**state.failures);}
  finally{state.refreshing=false;notifyTelemetryChange(server.id);}
}
export function readProgressiveDocker(server:StoredServer,intervalMs:unknown,ownerCookie?:string){
  const n=Number(intervalMs);const interval=Number.isFinite(n)&&n>0?Math.min(30_000,Math.max(2_000,n)):5_000;
  const state=dockerCache(server),now=Date.now();
  if(!state.refreshing&&now>=state.retryAt&&(state.updatedAt===null||now-state.updatedAt>=interval)){
    state.refreshing=true;void refreshDocker(server,state,interval);
  }
  const stale=state.failed||(state.updatedAt!==null&&now-state.updatedAt>interval+REQUEST_TIMEOUT_MS);
  // Owner-only SSH-derived metadata is overlaid for this exact authenticated
  // session, never added to the shared GraphQL inventory cache.
  const owner=state.mapped?.organizerSource==="flat"?readOwnerFolderView(server,ownerCookie):{value:null,refreshing:false};
  const docker=projectDockerUpdates(state,state.mapped&&owner.value?applyLegacyFolders(state.mapped,state.raw,owner.value):state.mapped,stale,now);
  return {docker,refreshing:state.refreshing||state.organizerPending!==null||state.organizerMapping||owner.refreshing,updatedAt:state.updatedAt,stale,
    organizerRefreshing:state.organizerAttemptedAt===null||state.organizerPending!==null||state.organizerMapping||owner.refreshing};
}
export function needsOwnerFolders(server:StoredServer){
  const mapped=dockerCache(server).mapped;return !mapped||mapped.organizerSource==="flat";
}
export function projectOwnerDockerSnapshot(server:StoredServer,snapshot:ReturnType<typeof readProgressiveDocker>,ownerKey:string|undefined){
  if(snapshot.docker?.organizerSource!=="flat")return snapshot;
  const owner=cachedOwnerFolderView(server,ownerKey);
  const state=dockerCache(server);
  return {...snapshot,docker:owner.value?applyLegacyFolders(snapshot.docker,state.raw,owner.value):snapshot.docker,
    refreshing:snapshot.refreshing||owner.refreshing,organizerRefreshing:snapshot.organizerRefreshing||owner.refreshing};
}
export async function fetchDocker(ownerCookie?:string):Promise<DockerResponse>{
  const server=await loadServer();
  if(!server)throw Error("Server not configured yet.");
  const state=dockerCache(server);
  const raw=await readDockerRaw(server,state);
  // Explicit complete reads (including folder-action authorization) validate
  // current metadata. A stale grouping must never authorize a write.
  const organizer=await readDockerOrganizer(server,state);
  let mapped:DockerResponse=await groupDocker(server,raw,organizer);
  // Whole-folder writes always recheck current owner-authenticated metadata,
  // not a browser response or cached layout.
  if(mapped.organizerSource==="flat"){
    const owner=await fetchOwnerFolderView(server,ownerCookie);
    if(owner)mapped=applyLegacyFolders(mapped,raw,owner);
  }
  const current=await loadServer();
  if(!current||nativeProfileFingerprint(current)!==state.fingerprint||dockerCaches.get(server.id)!==state)throw Error("Active server changed");
  rememberIcons(state,mapped);
  return mapped;
}

export async function fetchVms(server?:StoredServer): Promise<VmsResponse> {
  const data = await gqlRequest<unknown>("query Vms { vms { domains { id name state } } }",{},server);
  return mapVms(data);
}

export async function fetchShares(server?:StoredServer): Promise<SharesResponse> {
  const data = await gqlRequest<{ shares?: Array<Record<string, unknown>> }>(
    "query Shares { shares { id name allocator splitLevel size used free cache include exclude } }",{},server
  );
  return {
    shares: (data.shares ?? []).map((share) => {
      const size = Number(share.size ?? 0);
      const used = Number(share.used ?? 0);
      const free = Number(share.free ?? 0);
      const denominator = size > 0 ? size : used + free;
      const usagePercent = denominator > 0 ? Math.round((used / denominator) * 100) : 0;
      const include = Array.isArray(share.include)
        ? (share.include as unknown[]).filter((value) => typeof value === "string" && value.trim().length > 0)
        : [];
      const exclude = Array.isArray(share.exclude)
        ? (share.exclude as unknown[]).filter((value) => typeof value === "string" && value.trim().length > 0)
        : [];
      const location =
        include.length > 0
          ? `Include: ${include.join(", ")}`
          : exclude.length > 0
            ? `Exclude: ${exclude.join(", ")}`
            : "All disks";
      return {
        id: String(share.id ?? "-"),
        name: String(share.name ?? "-"),
        allocator: String(share.allocator ?? "-"),
        splitLevel: String(share.splitLevel ?? "-"),
        size: formatKilobytesToHuman(size),
        used: formatKilobytesToHuman(used),
        free: formatKilobytesToHuman(free),
        cached: share.cache == null ? "-" : share.cache ? "yes" : "no",
        usagePercent,
        location,
      };
    }),
  };
}

async function tryMutation(
  mutationCandidates: Array<{ query: string; variables: Record<string, unknown> }>,
  selectedServer?: StoredServer,
): Promise<void> {
  const failures: string[] = [];
  for (const candidate of mutationCandidates) {
    try {
      await gqlRequest<unknown>(candidate.query, candidate.variables, selectedServer);
      return;
    } catch (error) {
      failures.push(error instanceof Error ? error.message : "Unknown mutation failure");
    }
  }
  throw new Error(failures.join(" | "));
}

export class DockerDeleteRejected extends Error {
  constructor(message:string,readonly status:403|409){super(message);}
}
const activeDockerDeletes=new Set<string>();
export function hasDockerDeleteScopes(scopes:string[]):boolean {
  // Some native releases omit scope headers. Their API remains the
  // authoritative DELETE_ANY check; reject explicit unrelated scopes locally.
  if(isUncertainScopes(scopes))return true;
  return scopes.some(scope=>["admin","write","delete_any","docker:delete_any","delete_any:docker","write:docker","docker:write"].includes(scope.trim().toLowerCase()));
}
export function isFullDockerId(id:string):boolean{
  return /^(?:[^:]+:)?[a-f0-9]{64}$/.test(id);
}
export const DELETE_DOCKER_STATES=["RUNNING","EXITED","PAUSED"] as const;
export async function deleteContainer(containerId:string,name:string,state:string,expectedServerId:string):Promise<void>{
  const server=await loadServer();
  if(!server||server.id!==expectedServerId)throw new DockerDeleteRejected("Active server changed; reopen the confirmation.",409);
  if(!hasWriteScopes(server.scopes)||!hasDockerDeleteScopes(server.scopes))throw new DockerDeleteRejected("Docker delete permission is required.",403);
  if(!isFullDockerId(containerId)||!DELETE_DOCKER_STATES.some(value=>value===state))
    throw new DockerDeleteRejected("Container identity or state is unavailable.",409);
  const key=JSON.stringify([server.id,containerId]);
  if(activeDockerDeletes.has(key))throw new DockerDeleteRejected("Container deletion is already being submitted.",409);
  activeDockerDeletes.add(key);
  try{
    const verifyProfile=async()=>{
      const current=await loadServer();
      if(!current||nativeProfileFingerprint(current)!==nativeProfileFingerprint(server))
        throw new DockerDeleteRejected("Active server changed; reopen the confirmation.",409);
    };
    // Hold one lane slot from the live identity read through dispatch, so a
    // competing PWA lifecycle write cannot invalidate the confirmed state
    // while this delete waits behind it. Native clients outside this process
    // can still change state; the immutable ID prevents deleting a replacement.
    await enqueueNative(server,false,undefined,async()=>{
      await verifyProfile();
      // Explicitly bypass inventory caching on releases that support it.
      // An incompatible read fails closed; do not fall back to stale data.
      const fresh=await requestNativeGraphql<{docker?:{containers?:unknown}}>(
        server,"query DockerDeleteIdentity { docker { containers(skipCache: true) { id names state } } }",{});
      const rows=fresh.docker?.containers;
      const matches=Array.isArray(rows)?rows.filter(row=>row?.id===containerId):[];
      if(matches.length!==1||!Array.isArray(matches[0].names)||typeof matches[0].names[0]!=="string"||
        matches[0].names[0].replace(/^\//,"")!==name||matches[0].state!==state)
        throw new DockerDeleteRejected("Container identity or state changed; reopen the confirmation.",409);
      await verifyProfile();
      // Native deletion is deliberately forceful, as disclosed in confirmation.
      // NO alternate mutation or retry on ambiguous error, no image removal.
      try{
        const deleted=await requestNativeGraphql<{docker?:{removeContainer?:unknown}}>(
          server,"mutation DockerDelete($id: PrefixedID!) { docker { removeContainer(id: $id, withImage: false) } }",{id:containerId});
        if(deleted.docker?.removeContainer!==true)throw Error("Native API did not confirm container deletion.");
      }finally{
        // Both success and uncertain mutation outcomes require fresh inventory.
        // Do not reuse a pre-write sample as evidence of the current state.
        const cache=dockerCaches.get(server.id);
        if(cache?.fingerprint===nativeProfileFingerprint(server))dockerCaches.delete(server.id);
        notifyTelemetryChange(server.id);
      }
    });
  }finally{activeDockerDeletes.delete(key);}
}

export async function runContainerAction(
  containerId: string,
  action: "start" | "stop" | "restart",
  expectedServerId?: string,
): Promise<void> {
  // Bind folder requests to the server named in their confirmation. A change
  // in the global active server must never retarget a queued write.
  const server = expectedServerId ? await loadServer() : undefined;
  if (expectedServerId && (!server || server.id !== expectedServerId)) {
    throw new Error("Active server changed; reopen the folder confirmation.");
  }
  if (server && !hasWriteScopes(server.scopes)) throw new Error("Server is read-only.");
  if (action === "restart") {
    await tryMutation([
      {
        query: "mutation DockerStop($id: PrefixedID!) { docker { stop(id: $id) { id } } }",
        variables: { id: containerId },
      },
    ], server ?? undefined);
    await tryMutation([
      {
        query: "mutation DockerStart($id: PrefixedID!) { docker { start(id: $id) { id } } }",
        variables: { id: containerId },
      },
    ], server ?? undefined);
    return;
  }

  const dockerMutation = action === "start" ? "start" : "stop";
  if (server) {
    // Folders are only exposed by the modern organizer. Use its modern
    // mutation once: an ambiguous timeout must not trigger legacy retries.
    await gqlRequest<unknown>(
      `mutation DockerAction($id: PrefixedID!) { docker { ${dockerMutation}(id: $id) { id } } }`,
      { id: containerId }, server,
    );
    return;
  }
  await tryMutation([
    {
      query: `mutation DockerAction($id: PrefixedID!) { docker { ${dockerMutation}(id: $id) { id } } }`,
      variables: { id: containerId },
    },
    {
      query: "mutation DockerLegacyAction($id: String!, $action: String!) { dockerContainerAction(id: $id, action: $action) { __typename } }",
      variables: { id: containerId, action },
    },
    {
      query: "mutation DockerLegacyAction($id: String!, $action: String!) { dockerAction(id: $id, action: $action) { __typename } }",
      variables: { id: containerId, action },
    },
  ], server ?? undefined);
}

export async function runVmAction(
  vmId: string,
  action: "start" | "stop" | "pause" | "resume" | "forceStop" | "reboot" | "reset",
): Promise<void> {
  const vmMutationMap: Record<
    "start" | "stop" | "pause" | "resume" | "forceStop" | "reboot" | "reset",
    string
  > = {
    start: "start",
    stop: "stop",
    pause: "pause",
    resume: "resume",
    forceStop: "forceStop",
    reboot: "reboot",
    reset: "reset",
  };
  const vmMutation = vmMutationMap[action];
  const legacyAction = action === "forceStop" ? "force-stop" : action.toLowerCase();
  await tryMutation([
    {
      query: `mutation VmAction($id: PrefixedID!) { vm { ${vmMutation}(id: $id) } }`,
      variables: { id: vmId },
    },
    {
      query: "mutation VmAction($id: String!, $action: String!) { vmAction(id: $id, action: $action) { __typename } }",
      variables: { id: vmId, action: legacyAction },
    },
    {
      query: "mutation VmAction($id: String!, $action: String!) { virtualMachineAction(id: $id, action: $action) { __typename } }",
      variables: { id: vmId, action: legacyAction },
    },
  ]);
}

export class ArrayActionRejected extends Error {
  constructor(message:string,readonly status:403|409){super(message);}
}
const activeArrayActions=new Set<string>();
export async function runArrayAction(action:"start"|"stop",expectedServerId?:string):Promise<void>{
  const server=await loadServer();
  if(!server||(expectedServerId&&server.id!==expectedServerId))throw new ArrayActionRejected("Active server changed; reopen the array confirmation.",409);
  if(!hasWriteScopes(server.scopes))throw new ArrayActionRejected("Server is read-only.",403);
  if(activeArrayActions.has(server.id))throw new ArrayActionRejected("An array action is already being submitted.",409);
  activeArrayActions.add(server.id);
  try{
    // The user's explicit action is the only time we re-read this state.
    // Never mutate based on cached telemetry or an old dialog in another tab.
    const fresh=await gqlRequest<{array?:{state?:unknown}}>("query ArrayActionState { array { state } }",{},server);
    if(fresh.array?.state!==(action==="start"?"STOPPED":"STARTED"))throw new ArrayActionRejected("Array state changed or is unavailable; reopen the confirmation.",409);
    const verifyProfile=async()=>{
      const current=await loadServer();
      if(!current||nativeProfileFingerprint(current)!==nativeProfileFingerprint(server))
        throw new ArrayActionRejected("Active server changed; reopen the array confirmation.",409);
    };
    await verifyProfile();
    const desiredState=action==="start"?"START":"STOP";
    try{
      await gqlRequest("mutation ArraySetState($desiredState: ArrayStateInputState!) { array { setState(input: { desiredState: $desiredState }) { id } } }",{desiredState},server);
    }catch(error){
      // Only a schema rejection establishes that the first mutation did not
      // execute. Do not retry an ambiguous transport/resolver failure.
      if(!isSchemaCompatibilityError(error))throw error;
      await verifyProfile();
      await gqlRequest("mutation ArrayAction($action: String!) { arrayAction(action: $action) { __typename } }",{action},server);
    }
    notifyTelemetryChange(server.id);
  }finally{activeArrayActions.delete(server.id);}
}

export async function archiveNotification(notificationId: string,selectedServer?:StoredServer): Promise<void> {
  await tryMutation([
    {
      query: "mutation ArchiveNotification($id: PrefixedID!) { archiveNotification(id: $id) { id } }",
      variables: { id: notificationId },
    },
  ],selectedServer);
}

/** True when we only have the default/fallback scope (no real scope headers from Unraid). */
function isUncertainScopes(scopes: string[]): boolean {
  if (scopes.length === 0) return true;
  if (scopes.length === 1 && scopes[0].toLowerCase() === "read:monitoring") return true;
  return false;
}

export function hasWriteScopes(scopes: string[]): boolean {
  if (isUncertainScopes(scopes)) {
    return true;
  }
  const lower = scopes.map((scope) => scope.toLowerCase());
  return (
    lower.some((scope) => scope.includes("admin")) ||
    lower.some((scope) => scope.includes("write")) ||
    lower.some((scope) =>
      UNRAID_WRITE_ACTIONS.some((action) => scope.includes(action)),
    )
  );
}

function sanitizeForIconPath(value: string): string {
  return value
    .toLowerCase()
    .replace(/^\//, "")
    .replace(/[^a-z0-9._-]+/g, "-");
}

export async function fetchDockerIcon(containerId:string,expectedServerId?:string):Promise<IconResult>{
  const server=await loadServer();
  if(!server||(expectedServerId&&server.id!==expectedServerId))return null;
  const state=dockerCache(server),meta=state.iconRows.get(containerId);
  // Each successful inventory supplies the same name/image/icon metadata.
  // Never enqueue a separate native GraphQL request for every visible image.
  if(!meta)return null;
  const metadata=JSON.stringify(meta),prior=state.icons.get(containerId);
  async function stillAuthorized(result:IconResult){
    const current=await loadServer();
    return current&&nativeProfileFingerprint(current)===state.fingerprint&&dockerCaches.get(current.id)===state?result:null;
  }
  if(prior?.metadata===metadata&&Date.now()<prior.expires)return stillAuthorized(await prior.promise);
  const nameSlug=sanitizeForIconPath(meta.name),imageSlug=sanitizeForIconPath(meta.image.split("/").pop()?.split(":")[0]??"");
  const candidates=[meta.iconUrl,...[nameSlug,imageSlug].filter(Boolean).flatMap(slug=>[
    `/plugins/dynamix.docker.manager/images/${slug}-icon.png`,
    `/plugins/dynamix.docker.manager/images/${slug}.png`,
    `/plugins/dynamix.docker.manager/images/${slug}.jpg`,
  ])].filter(Boolean);
  const promise=(async()=>{
    for(const candidate of new Set(candidates)){
      try{
        const absolute=new URL(candidate,server.baseUrl);
        // Native API keys are only sent to the configured Unraid origin.
        // External genuine icons remain direct, no-referrer browser images.
        if(absolute.origin!==new URL(server.baseUrl).origin||absolute.username||absolute.password)continue;
        const icon=await requestBinary(server.apiKey,server.trustSelfSigned,absolute.href);
        if(icon)return icon;
      }catch{/* Invalid icon URL, try local metadata candidates. */}
    }
    return null;
  })();
  state.icons.set(containerId,{metadata,expires:Date.now()+DOCKER_ICON_CACHE_INTERVAL,promise});
  return stillAuthorized(await promise);
}
