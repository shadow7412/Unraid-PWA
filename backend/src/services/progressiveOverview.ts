import { notifyTelemetryChange } from "./telemetryEvents.js";
import { gqlRequest, isSchemaCompatibilityError, nativeProfileFingerprint } from "./unraidClient.js";
import type { StoredServer } from "./secretStore.js";
import { mapDocker, mapOverview, mapVms } from "./mappers.js";
import { mapNativeDashboard,readDiskLocation } from "./nativeDashboard.js";

// Existing UI refresh preferences are 2--30 seconds; slower dashboard details
// already refreshed every 30 seconds. Use those cadences for server coalescing.
const DETAILS_INTERVAL=30_000;
const MAX_BACKOFF=60_000;
const OPTIONAL_RETRY=300_000; // avoid hammering a repeatedly failing 15s resolver
export function normalizeOverviewInterval(value:unknown):number {
  const n=typeof value==="string"&&value.trim()?Number(value):typeof value==="number"?value:NaN;
  return Number.isFinite(n)?Math.min(30_000,Math.max(2_000,Math.round(n))):5_000;
}
const SECTION_QUERIES = {
  identity:[
    "query DashboardIdentityCore { vars { name version regTy } }",
    "query DashboardIdentityCompatible { vars { name version } }",
  ],
  totals:[
    "query DashboardTotals { metrics { cpu { percentTotal } memory { percentTotal used total free available buffcache } } }",
    "query DashboardTotalsCompatible { metrics { cpu { percentTotal } memory { percentTotal used total free } } }",
  ],
  storage:[
    "query DashboardStorage { array { state capacity { kilobytes { used free total } } parityCheckStatus { date duration speed status progress errors running } } }",
    "query DashboardStorageCompatible { array { state capacity { kilobytes { used free total } } parityCheckStatus { status progress errors running } } }",
  ],
  cores:["query DashboardLogicalCpus { metrics { cpu { cpus { percentTotal } } } }"],
  hardware:[
    "query DashboardHardware { info { cpu { brand cores threads speed } os { distro platform kernel hostname } baseboard { manufacturer model } } }",
    "query DashboardHardwareFallback { info { cpu { brand cores threads speed } os { distro kernel hostname } } }",
  ],
  board:["query DashboardBoard { info { system { manufacturer model version } os { arch uefi } baseboard { version memSlots memMax } cpu { socket speedmin speedmax } } }"],
  case:["query DashboardCase { info { display { case { base64 } } } }"],
  interfaces:[
    "query DashboardInterfacesCompatible { info { devices { network { iface model vendor virtual speed dhcp } } } }",
    "query DashboardInterfaces { info { primaryNetwork { name } networkInterfaces { name description speed duplex mtu internal virtual operstate ipv4Addresses { address } } } }",
  ],
  uptime:["query DashboardUptime { info { time os { uptime } } }"],
  gpu:["query DashboardGpu { info { devices { gpu { id type vendorname productid } } } }"],
  package:["query DashboardCpuPackage { info { cpu { packages { totalPower temp } } } }"],
  network:["query DashboardAccessUrls { network { accessUrls { type name ipv4 ipv6 } } }"],
  notifications:["query DashboardNotifications { notifications { overview { unread { info warning alert total } } warningsAndAlerts { id title importance timestamp description } } }",
    "query DashboardNotificationsCompatible { notifications { overview { unread { info warning alert total } } list(filter: { type: UNREAD, offset: 0, limit: 25 }) { id title importance timestamp description } } }",
    "query DashboardNotificationsCountOnly { notifications { overview { unread { info warning alert total } } } }",
    "query DashboardNotificationsListOnly { notifications { warningsAndAlerts { id title importance timestamp description } } }",
    "query DashboardNotificationsLegacyListOnly { notifications { list(filter: { type: UNREAD, offset: 0, limit: 25 }) { id title importance timestamp description } } }"],
  power:["query DashboardPower { upsDevices { id name model status battery { chargeLevel estimatedRuntime health } power { inputVoltage outputVoltage loadPercentage } } }"],
  docker:["query DashboardDockerCount { docker { containers { id state status } } }"],
  vms:["query DashboardVmCount { vms { domains { id state } } }"],
  users:["query DashboardUser { me { name } }"],
} as const;
type Section=keyof typeof SECTION_QUERIES;
type SectionState="loading"|"ready"|"stale"|"unavailable";
type Raw=Record<string,unknown>;
const object=(value:unknown):Raw=>value&&typeof value==="object"&&!Array.isArray(value)?value as Raw:{};
type Entry={data:Raw|null;updatedAt:number|null;attemptedAt:number|null;retryAt:number;failed:boolean;variant:number|null;generation:number;dirty:boolean};
type ProfileCache={fingerprint:string;sections:Record<Section,Entry>;refreshing:boolean;optionalRefreshing:boolean;nextAllowedAt:number;transportFailures:number;locations:Awaited<ReturnType<typeof readDiskLocation>>;rendered:{overview:ReturnType<typeof buildOverview>}|null;compatibleRendered:{mask:string;overview:ReturnType<typeof buildOverview>}|null};
const ORDER:Section[]=["identity","totals","storage","cores","notifications","power","docker","vms","network","users","hardware","board","case","interfaces","gpu","package","uptime"];
const OPTIONAL:ReadonlySet<Section>=new Set(["hardware","board","case","interfaces","gpu","package","uptime"]);
const STATIC:ReadonlySet<Section>=new Set(["hardware","board","case","gpu"]);
const profiles=new Map<string,ProfileCache>();
function entry():Entry{return{data:null,updatedAt:null,attemptedAt:null,retryAt:0,failed:false,variant:null,generation:0,dirty:false};}
function profileCache(server:StoredServer):ProfileCache {
  const fingerprint=nativeProfileFingerprint(server);
  const prior=profiles.get(server.id);
  if(prior?.fingerprint===fingerprint)return prior;
  const result:ProfileCache={fingerprint,sections:Object.fromEntries(ORDER.map(section=>[section,entry()])) as Record<Section,Entry>,refreshing:false,optionalRefreshing:false,nextAllowedAt:0,transportFailures:0,locations:null,rendered:null,compatibleRendered:null};
  profiles.set(server.id,result);
  return result;
}
function delay(section:Section,interval:number,cache:ProfileCache):number{
  if(STATIC.has(section))return Infinity; // confirmed static metadata lives for the saved profile/process
  if(section==="totals"||section==="cores")return interval;
  if(section==="storage"&&object(object(cache.sections.storage.data?.array).parityCheckStatus).running===true)return interval;
  return DETAILS_INTERVAL;
}
function due(section:Section,interval:number,cache:ProfileCache,now:number):boolean{
  const state=cache.sections[section];
  return now>=state.retryAt&&(state.updatedAt===null||state.dirty||now-state.updatedAt>=delay(section,interval,cache));
}
function validSection(section:Section,value:Raw):boolean {
  switch(section){
    case "identity":return Object.keys(object(value.vars)).length>0;
    case "totals":return Object.keys(object(value.metrics)).length>0;
    case "cores":return Array.isArray(object(object(value.metrics).cpu).cpus);
    case "storage":return Object.keys(object(value.array)).length>0;
    case "interfaces":return Array.isArray(object(value.info).networkInterfaces)||Array.isArray(object(object(value.info).devices).network);
    case "hardware":case "board":case "case":case "gpu":case "package":case "uptime":return Object.keys(object(value.info)).length>0;
    case "network":return Array.isArray(object(value.network).accessUrls);
    case "notifications":return Object.keys(object(value.notifications)).length>0;
    case "power":return Array.isArray(value.upsDevices);
    case "docker":return Array.isArray(object(value.docker).containers);
    case "vms":return Array.isArray(object(value.vms).domains);
    case "users":return typeof object(value.me).name==="string";
  }
}
const transportFailure=(error:unknown)=>error instanceof Error&&/Unable to reach Unraid GraphQL endpoint|No data returned by Unraid GraphQL API|Unraid request failed: 5/i.test(error.message);
async function querySection(server:StoredServer,section:Section,state:Entry):Promise<Raw>{
  const queries=SECTION_QUERIES[section];
  // Reuse only the variant that actually succeeded. A later validation error
  // invalidates that choice; resolver/transport errors never select fallbacks.
  const variants=state.variant===null?queries.map((_,i)=>i):[state.variant,...queries.map((_,i)=>i).filter(i=>i!==state.variant)];
  let lastError:unknown;
  for(const index of variants){
    try {
      const raw=object(await gqlRequest<unknown>(queries[index],{},server,OPTIONAL.has(section)));
      if(!validSection(section,raw))throw new Error("Section unavailable");
      state.variant=index;return raw;
    } catch(error){
      if(!isSchemaCompatibilityError(error))throw error;
      state.variant=null;lastError=error;
    }
  }
  throw lastError;
}
async function refresh(server:StoredServer,cache:ProfileCache,interval:number,requested:Section[],optional=false):Promise<void> {
  try {
    for(const section of requested){
      if(profiles.get(server.id)!==cache)return;
      const state=cache.sections[section], requestedAt=Date.now(), generation=state.generation;
      if(!due(section,interval,cache,requestedAt))continue;
      state.attemptedAt=requestedAt;
      try{
        const data=await querySection(server,section,state);
        // An archive or profile change may invalidate this result while in flight.
        if(state.generation!==generation||profiles.get(server.id)!==cache)continue;
        state.data=data;state.updatedAt=Date.now();state.failed=false;state.retryAt=0;state.dirty=false;
        if(!optional)cache.transportFailures=0;cache.rendered=null;cache.compatibleRendered=null;
        if(section==="hardware"){cache.locations=await readDiskLocation(server.id);cache.rendered=null;cache.compatibleRendered=null;}
        notifyTelemetryChange(server.id);
      }catch(error){
        state.failed=true;
        state.retryAt=Date.now()+(STATIC.has(section)?OPTIONAL_RETRY:delay(section,interval,cache));
        if(optional){state.retryAt=Date.now()+Math.max(OPTIONAL_RETRY,STATIC.has(section)?OPTIONAL_RETRY:delay(section,interval,cache));notifyTelemetryChange(server.id);continue;}
        if(transportFailure(error)){
          cache.transportFailures++;
          // Abort this batch if native transport is unavailable; don't multiply
          // timeouts. Next request can try other due sections after recovery.
          const backoff=Math.min(MAX_BACKOFF,interval*2**cache.transportFailures);
          cache.nextAllowedAt=Date.now()+backoff;
          state.retryAt=cache.nextAllowedAt+delay(section,interval,cache);
          break;
        }
      }
    }
  }finally{if(optional)cache.optionalRefreshing=false;else cache.refreshing=false;notifyTelemetryChange(server.id);}
}
function sectionStatus(section:Section,interval:number,cache:ProfileCache,now:number,requested:boolean):{state:SectionState;updatedAt:number|null}{
  const e=cache.sections[section];
  if(e.updatedAt!==null)return {state:e.failed||e.dirty||now-e.updatedAt>=delay(section,interval,cache)?"stale":"ready",updatedAt:e.updatedAt};
  return {state:e.failed||!requested||(!cache.refreshing&&now<cache.nextAllowedAt)?"unavailable":"loading",updatedAt:null};
}
const numberPresent=(v:unknown):boolean=>(typeof v==="number"&&Number.isFinite(v))||(typeof v==="string"&&v.trim()!==""&&Number.isFinite(Number(v)));
function buildOverview(cache:ProfileCache,visible?:ReadonlySet<Section>){
  const included=(key:Section)=>!visible||visible.has(key);
  const section=(key:Section)=>included(key)?cache.sections[key].data??{}:{};
  if(!ORDER.some(key=>included(key)&&cache.sections[key].data!==null))return null;
  const basic=object(section("hardware").info), board=object(section("board").info), packages=object(section("package").info);
  const interfaces=object(section("interfaces").info),gpu=object(section("gpu").info),uptime=object(section("uptime").info);
  const info={...basic,...board,...object(section("case").info),...interfaces,...gpu,...uptime,
    devices:{...object(interfaces.devices),...object(gpu.devices)},cpu:{...object(basic.cpu),...object(board.cpu),...object(packages.cpu)},
    os:{...object(basic.os),...object(board.os),...object(uptime.os)},baseboard:{...object(basic.baseboard),...object(board.baseboard)}};
  const cpu=object(info.cpu), metrics=object(section("totals").metrics), cpuMetrics=object(metrics.cpu), memory=object(metrics.memory);
  const array=object(section("storage").array), capacity=object(object(array.capacity).kilobytes), parity=object(array.parityCheckStatus);
  const notification=object(section("notifications").notifications);
  const unread=object(object(notification.overview).unread);
  const warnings=Array.isArray(notification.warningsAndAlerts)?notification.warningsAndAlerts.filter(v=>v&&typeof v==="object"):Array.isArray(notification.list)?notification.list.filter(v=>v&&typeof v==="object"):[];
  const network=object(section("network").network);
  const rawUps=Array.isArray(section("power").upsDevices)?(section("power").upsDevices as unknown[]).filter(v=>v&&typeof v==="object"):[];
  const core={vars:section("identity").vars,info,metrics,array};
  const mapped=mapOverview({core,notifications:{notifications:{overview:notification.overview,warningsAndAlerts:warnings}},network:{network:{accessUrls:Array.isArray(network.accessUrls)?network.accessUrls.filter(v=>v&&typeof v==="object"):[]}},ups:{upsDevices:rawUps}});
  const perCore=object(object(section("cores").metrics).cpu).cpus;
  const dashboard=mapNativeDashboard({metrics:{cpu:{cpus:perCore}}},{info,me:section("users").me},included("hardware")?cache.locations:null);
  const memoryKnown=numberPresent(memory.percentTotal)||(numberPresent(memory.total)&&(numberPresent(memory.used)||numberPresent(memory.available)));
  const arrayKnown=numberPresent(capacity.used)&&numberPresent(capacity.total)&&Number(capacity.total)>0;
  const docker=section("docker"), vms=section("vms");
  const dockerSummary=validSection("docker",docker)?(()=>{const rows=mapDocker({docker:{containers:(object(docker.docker).containers as unknown[]).filter(v=>v&&typeof v==="object")}}).containers;return {running:rows.filter(r=>r.status==="running").length,stopped:rows.filter(r=>r.status==="stopped").length};})():null;
  return {...mapped,dashboard,
    availability:{cpu:numberPresent(cpuMetrics.percentTotal),memory:memoryKnown,notifications:Array.isArray(notification.warningsAndAlerts)||Array.isArray(notification.list),power:validSection("power",section("power")),accessUrls:validSection("network",section("network"))},
    cpuPercent:numberPresent(cpuMetrics.percentTotal)?mapped.cpuPercent:null,
    cpuCores:numberPresent(cpu.cores)?mapped.cpuCores:null,cpuThreads:numberPresent(cpu.threads)?mapped.cpuThreads:null,cpuSpeedGhz:numberPresent(cpu.speed)?mapped.cpuSpeedGhz:null,
    memoryPercent:memoryKnown?mapped.memoryPercent:null,arrayUsagePercent:arrayKnown?mapped.arrayUsagePercent:null,
    notifications:mapped.notifications.map((value,index)=>({...value,date:typeof object(warnings[index]).timestamp==="string"?value.date:"-"})),
    parity:{...mapped.parity,progress:numberPresent(parity.progress)?mapped.parity.progress:null,errors:numberPresent(parity.errors)?mapped.parity.errors:null},
    unreadNotifications:{info:numberPresent(unread.info)?mapped.unreadNotifications.info:null,warning:numberPresent(unread.warning)?mapped.unreadNotifications.warning:null,alert:numberPresent(unread.alert)?mapped.unreadNotifications.alert:null,total:numberPresent(unread.total)?mapped.unreadNotifications.total:null},
    ups:{devices:mapped.ups.devices.map((device,index)=>{const raw=object(rawUps[index]),battery=object(raw.battery),power=object(raw.power);return {...device,batteryLevel:numberPresent(battery.chargeLevel)?device.batteryLevel:null,estimatedRuntimeSeconds:numberPresent(battery.estimatedRuntime)?device.estimatedRuntimeSeconds:null,inputVoltage:numberPresent(power.inputVoltage)?device.inputVoltage:null,outputVoltage:numberPresent(power.outputVoltage)?device.outputVoltage:null,loadPercentage:numberPresent(power.loadPercentage)?device.loadPercentage:null};})},
    dockerSummary,vmSummary:validSection("vms",vms)?mapVms({vms:{domains:(object(vms.vms).domains as unknown[]).filter(v=>v&&typeof v==="object")}}).summary:null,
  };
}
/** Immediate snapshot, optionally starting due work. No background interval:
 * requests are demand-driven and never start a second concurrent batch. */
export function readProgressiveOverview(server:StoredServer,intervalMs:unknown,includeCores=false,continueOptionalAfterBatch=true){
  const interval=normalizeOverviewInterval(intervalMs),cache=profileCache(server),now=Date.now();
  const requested=ORDER.filter(section=>section!=="cores"||includeCores);
  const pending=requested.filter(section=>due(section,interval,cache,now));
  const dynamic=pending.filter(section=>!OPTIONAL.has(section)), optional=pending.filter(section=>OPTIONAL.has(section));
  if(!cache.refreshing&&dynamic.length&&now>=cache.nextAllowedAt){
    cache.refreshing=true;
    void refresh(server,cache,interval,dynamic).then(()=>{
      if(continueOptionalAfterBatch&&profiles.get(server.id)===cache&&!cache.optionalRefreshing&&optional.length&&cache.sections.totals.updatedAt!==null){
        cache.optionalRefreshing=true;void refresh(server,cache,interval,optional,true);
      }
    });
  }
  // First useful fast batch has priority. Once it completes, optional native
  // hardware can run on its own single lane without blocking dynamic reads.
  if(!cache.optionalRefreshing&&optional.length&&cache.sections.totals.updatedAt!==null&&(!cache.refreshing||cache.sections.hardware.attemptedAt!==null)){
    cache.optionalRefreshing=true;void refresh(server,cache,interval,optional,true);
  }
  // Reuse the mapped snapshot between native completions, avoiding repeated
  // case-image decoding and inventory mapping for each polling device.
  cache.rendered??={overview:buildOverview(cache)};
  return {overview:cache.rendered.overview,sections:Object.fromEntries(ORDER.map(section=>[section,sectionStatus(section,interval,cache,now,requested.includes(section))])),refreshing:cache.refreshing||cache.optionalRefreshing};
}
/**
 * Older installed clients must not run their previous monolithic queries:
 * they participate in the very same profile-scoped refresh and receive a
 * non-blocking projection in the original shape. They cannot display per-
 * section staleness, so withdraw stale sensor values and notification actions.
 * A previous server identity may identify the cached profile, with its true
 * timestamp/state; no other stale telemetry is presented as a current sample.
 */
export function readCompatibleOverview(server:StoredServer,part:"core"|"details"|"full",intervalMs?:unknown){
  const snapshot=readProgressiveOverview(server,intervalMs);
  const cache=profileCache(server);
  const visible=new Set(ORDER.filter(key=>snapshot.sections[key].state==="ready"||
    (key==="identity"&&snapshot.sections[key].updatedAt!==null)));
  const mask=ORDER.filter(key=>visible.has(key)).join(",");
  if(cache.compatibleRendered?.mask!==mask){
    cache.compatibleRendered={mask,overview:buildOverview(cache,visible)};
  }
  const overview=cache.compatibleRendered.overview;
  const metadata={sections:snapshot.sections,refreshing:snapshot.refreshing};
  if(!overview)return{overview:null,metadata};
  const states=ORDER.filter(key=>key!=="cores"&&(!OPTIONAL.has(key)||key==="hardware")).map(key=>snapshot.sections[key].state);
  const detailsState=states.includes("stale")?"stale":states.includes("loading")?"loading":states.includes("unavailable")?"unavailable":"ready";
  if(part!=="details")return{overview:{...overview,
    // Older dashboard builds render the array usage bar whenever "used" is
    // truthy. An absent value must not become a misleading zero-width bar.
    arrayUsed:overview.arrayUsagePercent===null?null:overview.arrayUsed,
    ...metadata,detailsState},metadata};
  const {dashboard,availability,ups,accessUrls,notifications,unreadNotifications,dockerSummary,vmSummary}=overview;
  // Do not replace the legacy client's separately fetched CPU/memory status.
  return{overview:{dashboard,availability:{notifications:availability.notifications,power:availability.power,accessUrls:availability.accessUrls},
    ups,accessUrls,notifications,unreadNotifications,dockerSummary,vmSummary,...metadata,detailsState},metadata};
}
export function hasCurrentProgressiveNotification(server:StoredServer,id:string):boolean{
  const cache=profileCache(server),state=cache.sections.notifications;
  if(sectionStatus("notifications",DETAILS_INTERVAL,cache,Date.now(),true).state!=="ready"||!state.data)return false;
  const n=object(state.data.notifications);
  const list=Array.isArray(n.warningsAndAlerts)?n.warningsAndAlerts:Array.isArray(n.list)?n.list:[];
  return list.some(item=>object(item).id===id);
}
export function invalidateProgressiveNotifications(serverId:string):void{
  const cached=profiles.get(serverId);
  if(cached){const state=cached.sections.notifications;state.generation++;state.dirty=true;state.retryAt=0;state.failed=false;}
}
export function forgetProgressiveOverview(serverId:string):void{profiles.delete(serverId);}
