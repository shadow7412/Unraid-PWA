import http, { type IncomingHttpHeaders } from "node:http";
import { createHash } from "node:crypto";
import https from "node:https";
import { loadServer, type StoredServer } from "./secretStore.js";
import type {
  ArrayResponse,
  DockerResponse,
  OverviewResponse,
  SharesResponse,
  VmsResponse,
  UnassignedDevices,
} from "../types/api.js";
import { mapArray, mapDocker, mapOverview, mapVms } from "./mappers.js";
import { withLegacyFolderView } from "./legacyFolderView.js";
import { mapNativeDashboard,readDiskLocation,readUnassignedDevices,mapUnassigned } from "./nativeDashboard.js";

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
export async function gqlRequest<T>(query: string, variables: Record<string, unknown> = {}, selectedServer?: StoredServer): Promise<T> {
  const server = selectedServer ?? await loadServer();
  if (!server) throw new Error("Server not configured yet.");

  // All callers using the same profile share one native transport lane, not
  // just one browser tab. Coalesce identical reads, never mutations.
  const lane=nativeLanes.get(server.id)??{tail:Promise.resolve(),reads:new Map<string,Promise<unknown>>()};
  nativeLanes.set(server.id,lane);
  const isRead=/^\s*query\b/.test(query);
  // A subsequent read must not reuse a pre-mutation result. The lane still
  // serializes those already queued, without coalescing or replaying writes.
  if(!isRead)lane.reads.clear();
  const key=JSON.stringify([nativeProfileFingerprint(server),query,variables]);
  const existing=isRead?lane.reads.get(key):undefined;
  if(existing)return existing as Promise<T>;
  const operation=query.match(/^\s*(?:query|mutation)\s+([A-Za-z_][A-Za-z_0-9]*)/)?.[1]??"anonymous";
  const result=lane.tail.then(async()=>{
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
  });
  if(isRead)lane.reads.set(key,result);
  lane.tail=result.catch(()=>undefined);
  void result.finally(()=>{
    if(isRead&&lane.reads.get(key)===result)lane.reads.delete(key);
    const tail=lane.tail;
    void tail.then(()=>{if(lane.tail===tail&&!lane.reads.size&&nativeLanes.get(server.id)===lane)nativeLanes.delete(server.id);});
  }).catch(()=>undefined);
  return result;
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

async function queryOverviewCore(server: StoredServer): Promise<unknown> {
  const queries = [
    "query OverviewCore { vars { name version regTy } info { time cpu { brand cores threads speed } os { distro platform kernel hostname uptime } baseboard { manufacturer model } } metrics { cpu { percentTotal cpus { percentTotal } } memory { percentTotal used total free available buffcache } } array { state capacity { kilobytes { used free total } } parityCheckStatus { date duration speed status progress errors running } } }",
    "query OverviewCoreCompatible { vars { name version regTy } info { time cpu { brand cores threads speed } os { distro platform kernel hostname uptime } baseboard { manufacturer model } } metrics { cpu { percentTotal } memory { percentTotal used total free available buffcache } } array { state capacity { kilobytes { used free total } } parityCheckStatus { date duration speed status progress errors running } } }",
    "query OverviewCoreFallback { vars { name version regTy } info { time cpu { brand cores threads speed } os { distro kernel hostname uptime } } metrics { cpu { percentTotal } memory { percentTotal used total free } } array { state capacity { kilobytes { used free total } } parityCheckStatus { status progress errors running } } }",
  ];
  let failure:unknown;
  for (const query of queries) {
    try { return await gqlRequest<unknown>(query, {}, server); }
    catch(error) { if(!isSchemaCompatibilityError(error)) throw error; failure=error; }
  }
  throw failure;
}
export async function fetchOverviewCore(selected?:StoredServer): Promise<OverviewResponse> {
  const server=selected??await loadServer();
  if(!server)throw new Error("Server not configured yet.");
  const core=await queryOverviewCore(server);
  const metrics=(core as {metrics?:{cpu?:{percentTotal?:unknown};memory?:{percentTotal?:unknown;used?:unknown;total?:unknown}}}).metrics;
  return {
    ...mapOverview({core}),
    dashboard:mapNativeDashboard(core,null,null),
    availability:{
      cpu:metrics?.cpu?.percentTotal!=null,
      memory:metrics?.memory?.percentTotal!=null || (metrics?.memory?.used!=null && metrics?.memory?.total!=null),
      notifications:false,power:false,accessUrls:false,
    },
  };
}
export type OverviewDetails = Pick<OverviewResponse,"dashboard"|"availability"|"ups"|"accessUrls"|"notifications"|"unreadNotifications"|"dockerSummary"|"vmSummary">;
export async function fetchOverviewDetails(selected?:StoredServer):Promise<OverviewDetails> {
  const server=selected??await loadServer();
  if(!server)throw new Error("Server not configured yet.");
  // Do not fan out optional resolvers on an already busy native API. If a
  // request cannot reach it, stop this batch instead of multiplying timeouts.
  const optional=async(query:string):Promise<unknown>=>{
    try{return await gqlRequest<unknown>(query,{},server);}
    catch(error){
      if(error instanceof Error && /Unable to reach Unraid GraphQL endpoint|No data returned by Unraid GraphQL API|Unraid request failed: 5/i.test(error.message))throw error;
      return null;
    }
  };
  const extras=await optional("query NativeDashboard { info { display { case { base64 } } system { manufacturer model version } os { arch uefi } baseboard { version memSlots memMax } cpu { socket speedmin speedmax packages { totalPower temp } } primaryNetwork { name } networkInterfaces { name description speed duplex mtu internal virtual operstate ipv4Addresses { address } } devices { gpu { id type vendorname productid } } } }") as Record<string,unknown>|null;
  const identity=await optional("query DashboardIdentity { me { name } }") as Record<string,unknown>|null;
  const locations=await readDiskLocation(server.id);
  const notificationCounts=await optional("query OverviewNotificationsOverview { notifications { overview { unread { info warning alert total } } } }") as {notifications?:{overview?:unknown}}|null;
  const notificationList=await optional("query OverviewNotificationsList { notifications { warningsAndAlerts { id title importance timestamp description } } }") as {notifications?:{warningsAndAlerts?:unknown}}|null;
  const fallback=notificationList?null:await optional("query OverviewNotificationsListFallback { notifications { list(filter: { type: UNREAD, offset: 0, limit: 25 }) { id title importance timestamp description } } }") as {notifications?:{list?:unknown}}|null;
  const network=await optional("query OverviewNetwork { network { accessUrls { type name ipv4 ipv6 } } }");
  const ups=await optional("query OverviewUps { upsDevices { id name model status battery { chargeLevel estimatedRuntime health } power { inputVoltage outputVoltage loadPercentage } } }");
  // The dashboard needs counts, not full Docker and VM inventories or organizer metadata.
  const docker=await optional("query DashboardDockerCount { docker { containers { id state status } } }") as {docker?:{containers?:unknown}}|null;
  const vms=await optional("query DashboardVmCount { vms { domains { id state } } }") as {vms?:{domains?:unknown}}|null;
  const notifications={notifications:{overview:notificationCounts?.notifications?.overview,warningsAndAlerts:notificationList?.notifications?.warningsAndAlerts??fallback?.notifications?.list}};
  const mapped=mapOverview({notifications,network,ups});
  return {
    dashboard:mapNativeDashboard(null,{...extras,...identity},locations),
    availability:{notifications:Boolean(notificationCounts?.notifications?.overview),power:ups!==null,accessUrls:network!==null},
    notifications:mapped.notifications,unreadNotifications:mapped.unreadNotifications,ups:mapped.ups,accessUrls:mapped.accessUrls,
    dockerSummary:Array.isArray(docker?.docker?.containers)?(()=>{const rows=mapDocker(docker).containers;return {running:rows.filter(r=>r.status==="running").length,stopped:rows.filter(r=>r.status==="stopped").length};})():null,
    vmSummary:Array.isArray(vms?.vms?.domains)?mapVms(vms).summary:null,
  };
}
export async function fetchOverview(): Promise<OverviewResponse> {
  const server=await loadServer();
  if(!server)throw new Error("Server not configured yet.");
  const core=await fetchOverviewCore(server);
  const details=await fetchOverviewDetails(server).catch(()=>null);
  if(!details)return core;
  return {...core,...details,availability:{...core.availability,...details.availability},
    dashboard:details.dashboard?{...details.dashboard,cpu:{...details.dashboard.cpu,logicalLoads:core.dashboard?.cpu.logicalLoads??[]}}:core.dashboard};
}

export async function fetchArray(): Promise<ArrayResponse> {
  let data: unknown;
  try {
    data = await gqlRequest<unknown>(
      "query Array { array { state capacity { kilobytes { used free total } } parityCheckStatus { status progress errors running } parities { id name device type fsType temp size fsUsed fsFree numErrors } disks { id name device type fsType temp size fsUsed fsFree numErrors } caches { id name device type fsType temp size fsUsed fsFree numErrors } } }",
    );
  } catch (error) {
    if(!isSchemaCompatibilityError(error))throw error;
    data = await gqlRequest<unknown>(
      "query ArrayFallback { array { state capacity { kilobytes { used free total } } parityCheckStatus { status progress errors running } disks { id name fsType temp size fsUsed fsFree numErrors } caches { id name fsType temp size fsUsed fsFree numErrors } } }",
    );
  }
  return mapArray(data);
}

export async function fetchUnassigned(expectedServerId: string): Promise<UnassignedDevices> {
  const server=await loadServer();
  if (!server || server.id !== expectedServerId) throw new Error("Active server changed; reopen Storage.");
  const plugin=await readUnassignedDevices(server.id);
  const query=plugin!==null
    ? "query UnassignedDeviceInventory { disks { device name vendor size interfaceType smartStatus } }"
    : "query UnassignedAssignableDisks { assignableDisks { device name vendor size interfaceType smartStatus } }";
  const data=await gqlRequest<unknown>(query,{},server).catch(()=>null);
  return mapUnassigned(server.id,data,plugin);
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

export async function fetchDocker(): Promise<DockerResponse> {
  const server = await loadServer();
  if (!server) throw new Error("Server not configured yet.");
  // This query is intentionally independent: older Unraid versions or an
  // organizer permission error must not invalidate the ordinary Docker list.
  const organizer = () => gqlRequest<{ docker?: { organizer?: unknown } }>(
    "query DockerOrganizer { docker { organizer { views { id rootId flatEntries { id type name parentId position meta { id names } } } } } }", {}, server,
  ).then((data) => data.docker?.organizer).catch(() => null);
  const queries = [
    "query Docker { docker { containers { id names image iconUrl webUiUrl labels status state created autoStart hostConfig { networkMode } ports { privatePort publicPort type } } } }",
    "query Docker { docker { containers { id names image iconUrl labels status state created autoStart hostConfig { networkMode } ports { privatePort publicPort type } } } }",
    "query Docker { docker { containers { id names image webUiUrl labels status state created autoStart hostConfig { networkMode } ports { privatePort publicPort type } } } }",
    "query Docker { docker { containers { id names image labels status state created autoStart hostConfig { networkMode } ports { privatePort publicPort type } } } }",
  ];
  let lastError: unknown = null;
  for (const query of queries) {
    try {
      const data = await gqlRequest<unknown>(query, {}, server);
      return { ...await withLegacyFolderView(mapDocker(data, await organizer()), data, server.id), serverId: server.id };
    } catch (error) {
      if(!isSchemaCompatibilityError(error))throw error;
      lastError=error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Docker query failed.");
}

export async function fetchVms(): Promise<VmsResponse> {
  const data = await gqlRequest<unknown>("query Vms { vms { domains { id name state } } }");
  return mapVms(data);
}

export async function fetchShares(): Promise<SharesResponse> {
  const data = await gqlRequest<{ shares?: Array<Record<string, unknown>> }>(
    "query Shares { shares { id name allocator splitLevel size used free cache include exclude } }",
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

export async function runArrayAction(action: "start" | "stop"): Promise<void> {
  const desiredState = action === "start" ? "START" : "STOP";
  await tryMutation([
    {
      query: "mutation ArraySetState($desiredState: ArrayStateInputState!) { array { setState(input: { desiredState: $desiredState }) { id } } }",
      variables: { desiredState },
    },
    {
      query: "mutation ArrayAction($action: String!) { arrayAction(action: $action) { __typename } }",
      variables: { action },
    },
  ]);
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

function toAbsoluteUrl(baseUrl: string, urlOrPath: string): string {
  if (/^https?:\/\//i.test(urlOrPath)) {
    return urlOrPath;
  }
  return `${baseUrl.replace(/\/$/, "")}/${urlOrPath.replace(/^\//, "")}`;
}

export async function fetchDockerIcon(
  containerId: string,
): Promise<{ data: Buffer; contentType: string } | null> {
  const server = await loadServer();
  if (!server) {
    return null;
  }

  const meta = await gqlRequest<{
    docker?: {
      container?: {
        names?: string[];
        image?: string;
        labels?: Record<string, unknown>;
      };
    };
  }>(
    "query DockerIconMeta($id: PrefixedID!) { docker { container(id: $id) { names image labels } } }",
    { id: containerId },
  ).catch(() => null);

  const container = meta?.docker?.container;
  if (!container) {
    return null;
  }

  const firstName = (container.names?.[0] ?? "").replace(/^\//, "");
  const imageName = (container.image ?? "").split("/").pop()?.split(":")[0] ?? "";
  const labels = container.labels ?? {};
  const labelIcon = typeof labels["net.unraid.docker.icon"] === "string" ? labels["net.unraid.docker.icon"] : "";
  const nameSlug = sanitizeForIconPath(firstName);
  const imageSlug = sanitizeForIconPath(imageName);
  const candidates = [
    labelIcon,
    `/plugins/dynamix.docker.manager/images/${nameSlug}-icon.png`,
    `/plugins/dynamix.docker.manager/images/${nameSlug}.png`,
    `/plugins/dynamix.docker.manager/images/${imageSlug}-icon.png`,
    `/plugins/dynamix.docker.manager/images/${imageSlug}.png`,
    `/plugins/dynamix.docker.manager/images/${nameSlug}.jpg`,
    `/plugins/dynamix.docker.manager/images/${imageSlug}.jpg`,
  ].filter((item) => item.length > 0);

  for (const candidate of candidates) {
    const absolute = toAbsoluteUrl(server.baseUrl, candidate);
    const icon = await requestBinary(server.apiKey, server.trustSelfSigned, absolute);
    if (icon) {
      return icon;
    }
  }

  return null;
}
