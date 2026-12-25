import { Activity, Archive, Bell, BellRing, CircleX, Cpu, Gauge, HardDrive, LayoutGrid, MemoryStick, Network, Thermometer, Server, CircuitBoard, Monitor, Users, Zap, Boxes } from "lucide-react";
import { formatRelativeDaysAgo, formatUnraidLine, formatUpsRuntime } from "../../lib/ui";
import type { Overview, DockerData, VmsData, Tab, NativeDashboard, OverviewSection } from "../../types";
import { BadgePill } from "../BadgePill";
import { FrostedCard } from "../FrostedCard";
import { IconRow } from "../IconRow";
import { ProgressBar } from "../ProgressBar";
import { SectionHeader } from "../SectionHeader";
import { StatusPill } from "../StatusPill";
import { UrlValue } from "./UrlValue";

type OverviewTabProps = {
  overview: Overview;
  coresExpanded: boolean;
  onCoresExpandedChange: (open:boolean)=>void;
  docker: DockerData | null;
  vms: VmsData | null;
  onNavigate: (tab: Tab) => void;
  canWriteControls: boolean;
  archivingNotificationId: string | null;
  onArchiveNotification: (notificationId: string) => void;
};
const numeric = (v:unknown):v is number => typeof v==="number"&&Number.isFinite(v);
const present = (v:unknown):v is string => typeof v==="string"&&v.trim()!==""&&v!=="-"&&v!=="Unknown CPU";
const shown = (v:unknown,unit=""):string => numeric(v)||present(v)?String(v)+unit:"—";

const SECTION_LABELS:Record<string,string>={identity:"Identity",totals:"Totals",storage:"Storage",hardware:"Hardware",cores:"Logical CPUs",network:"Access URLs",notifications:"Notifications",power:"UPS",docker:"Containers",vms:"VMs",users:"Users",case:"Case",locations:"Disk locations"};

function SectionFreshness({section,label}:{section:OverviewSection|undefined;label?:string}){
  if(!section||section.state==="ready")return null;
  const ts=numeric(section.updatedAt)?new Date(section.updatedAt):null;
  const time=ts&&Number.isFinite(ts.getTime())?ts:null;
  const action=section.state==="loading"?"Loading":section.state==="unavailable"?"Unavailable":"Cached";
  return <small className="dashboard-freshness" data-state={section.state}>
    {label&&label+": "}{action}{time&&<> · last updated <time dateTime={time.toISOString()} title={time.toLocaleString()}>{time.toLocaleTimeString()}</time></>}
  </small>;
}
const describe = (...parts:(string|undefined)[])=>parts.filter(Boolean).join(" ");

function InterfaceRow({ data }: { data: NonNullable<NativeDashboard["interfaces"]>[number] }) {
  return <div className="list-item dashboard-interface">
    <div className="row"><strong>{data.name}{data.primary?" · Primary":""}</strong><small>{shown(data.state)}</small></div>
    <small>{[numeric(data.speedMbps)?data.speedMbps+" Mb/s":null,data.duplex,numeric(data.mtu)?"MTU "+data.mtu:null].filter(Boolean).join(" · ")||"Link details unavailable"}</small>
    {Array.isArray(data.ipv4)&&data.ipv4.length>0&&<small>{data.ipv4.join(" · ")}</small>}
  </div>;
}

export function OverviewTab({ overview, coresExpanded, onCoresExpandedChange, docker, vms, onNavigate, canWriteControls, archivingNotificationId, onArchiveNotification }: OverviewTabProps) {
  const sections=overview.sections;
  const known=(key:string)=>!sections||sections[key]?.updatedAt!=null;
  const value=(key:string,v:unknown)=>known(key)?v:null;
  const freshness=(...keys:string[])=>keys.map(key=><SectionFreshness key={key} section={sections?.[key]} label={keys.length>1?(SECTION_LABELS[key]||key):undefined}/>);
  const native=overview.dashboard;
  const interfaces=known("hardware")&&Array.isArray(native?.interfaces)?native.interfaces:null;
  const primary=interfaces?.filter(row=>row.primary||!row.virtual)??[];
  const secondary=interfaces?.filter(row=>!row.primary&&row.virtual)??[];
  const cpu=known("hardware")?native?.cpu:undefined;
  const loads=known("cores")&&Array.isArray(native?.cpu?.logicalLoads)?native.cpu.logicalLoads:[];
  const upsDevices=known("power")&&Array.isArray(overview.ups?.devices)?overview.ups.devices:[];
  const notificationsAvailable=known("notifications")&&overview.availability?.notifications!==false;
  const notifications=notificationsAvailable&&Array.isArray(overview.notifications)?overview.notifications:[];
  const unread=known("notifications")?overview.unreadNotifications:undefined;
  const powerAvailable=known("power")&&overview.availability?.power!==false;
  // Under progressive polling every section has its own timestamps. Do not
  // borrow unlabelled data from a different tab's previous refresh.
  const dockerSummary=known("docker")?(overview.dockerSummary??(!sections?docker?.summary:undefined)):undefined;
  const vmSummary=known("vms")?(overview.vmSummary??(!sections?vms?.summary:undefined)):undefined;
  const parity=known("storage")?overview.parity:undefined;
  const parityCheck=known("storage")?overview.lastParityCheck:undefined;
  const parityStatus=typeof parity?.status==="string"?parity.status:"";
  const accessUrls=known("network")&&Array.isArray(overview.accessUrls)?overview.accessUrls:[];
  const gpu=known("hardware")&&Array.isArray(native?.gpu)?native.gpu:null;
  const locations=Array.isArray(native?.diskLocations)?native.diskLocations:null;
  const statuses=Object.entries(sections??{}).filter(([key])=>key!=="cores"||coresExpanded);
  const loading=statuses.some(([,section])=>section.state==="loading");
  const stale=statuses.some(([,section])=>section.state==="stale"||(section.state!=="ready"&&section.updatedAt!==null));
  const unavailable=statuses.some(([,section])=>section.state==="unavailable");
  // Section controls remain independently safe even while other data is loading.
  const canArchive=canWriteControls&&(!sections||sections.notifications?.state==="ready")&&notificationsAvailable;
  return (
  <div className="overview-grid native-dashboard">
    {(loading||stale||unavailable)&&<p className="dashboard-note" role="status">
      {loading&&"Loading telemetry… "}{stale&&"Showing last known telemetry where available. "}{unavailable&&"Some telemetry is unavailable."}
    </p>}
    <FrostedCard className="dashboard-server">
      <SectionHeader title="Server" />
      {freshness("identity","hardware","storage")}
      <div className="dashboard-server-identity">
        {(known("hardware")||known("case"))&&native?.caseImage?<img className="dashboard-server-image" src={native.caseImage} alt="Configured server case" />:<Server className="dashboard-server-generic" size={64} aria-hidden="true"/>}
        <div><strong>{(known("identity")&&present(overview.serverName)?overview.serverName:undefined)||(known("hardware")&&present(overview.hostname)?overview.hostname:undefined)||"Unraid"}</strong>{known("hardware")&&present(overview.hostname)&&overview.hostname!==overview.serverName&&<small>{overview.hostname}</small>}<small>{formatUnraidLine(known("hardware")?overview.osDistro??"":"",known("identity")?overview.licenseType??"":"",known("identity")?overview.unraidVersion??"":"")}</small></div>
      </div>
      <IconRow label="Uptime" value={shown(value("hardware",overview.uptime))} icon={Activity}/>
      <IconRow label="Array" value={shown(value("storage",overview.arrayState))} icon={HardDrive}/>
      <IconRow label="Used" value={shown(value("storage",overview.arrayUsed))} icon={Gauge}/>
      {known("storage")&&numeric(overview.arrayUsagePercent)&&<ProgressBar value={overview.arrayUsagePercent}/>}
      <small>{shown(value("storage",overview.arrayFree))} free of {shown(value("storage",overview.arrayTotal))}</small>
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Motherboard"/>
      {freshness("hardware")}
      <IconRow label="Model" value={shown(value("hardware",overview.motherboard))} icon={CircuitBoard}/>
      {known("hardware")&&native?.board?.version&&<IconRow label="Revision" value={native.board.version}/>}
      {known("hardware")&&native?.system?.manufacturer&&<IconRow label="System" value={describe(native.system.manufacturer,native.system.model)}/>}
      {known("hardware")&&native?.board?.memorySlots!=null&&<IconRow label="Memory slots" value={shown(native.board.memorySlots)}/>}
      {known("hardware")&&native?.board?.maximumMemory&&<IconRow label="Maximum memory" value={native.board.maximumMemory}/>}
    </FrostedCard>

    <FrostedCard className="dashboard-processor">
      <SectionHeader title="Processor"/>
      {freshness("totals","hardware")}
      <strong className="dashboard-processor-name">{shown(value("hardware",overview.cpuModel))}</strong>
      <IconRow label="CPU" value={overview.availability?.cpu===false?"—":shown(value("totals",overview.cpuPercent),"%")} icon={Cpu}/>
      {known("totals")&&overview.availability?.cpu!==false&&numeric(overview.cpuPercent)&&<ProgressBar value={overview.cpuPercent}/>}
      <small>{shown(value("hardware",numeric(overview.cpuCores)&&overview.cpuCores>0?overview.cpuCores:null))} cores / {shown(value("hardware",numeric(overview.cpuThreads)&&overview.cpuThreads>0?overview.cpuThreads:null))} threads · {known("hardware")&&numeric(overview.cpuSpeedGhz)&&overview.cpuSpeedGhz>0?overview.cpuSpeedGhz.toFixed(2)+" GHz":"clock unavailable"}</small>
      {cpu?.socket&&<IconRow label="Socket" value={cpu.socket}/>}
      {cpu?.packageTempC!=null&&<IconRow label="Package temperature" value={shown(cpu.packageTempC," °C")} icon={Thermometer}/>}
      <details className="dashboard-details" open={coresExpanded} onToggle={event=>onCoresExpandedChange(event.currentTarget.open)}>
        <summary>Logical CPUs{loads.length?` (${loads.length})`:known("hardware")&&numeric(overview.cpuThreads)&&overview.cpuThreads>0?` (${overview.cpuThreads})`:""}</summary>
        {coresExpanded&&<>{freshness("cores")}
        {loads.length?<div className="dashboard-core-grid">{loads.map((load,index)=><div className="dashboard-core" key={index}>
          <small>CPU {index} · {shown(load,"%")}</small>{numeric(load)&&<ProgressBar value={load}/>}
        </div>)}</div>:<small>{sections?.cores?.state==="unavailable"?"Logical CPU telemetry unavailable.":sections?.cores?.state==="ready"?"No logical CPU telemetry reported.":"Loading logical CPU telemetry…"}</small>}</>}
      </details>
    </FrostedCard>

    <FrostedCard className="overview-usage">
      <SectionHeader title="System"/>
      {freshness("totals","hardware")}
      <IconRow label="Kernel" value={shown(value("hardware",overview.kernelVersion))} icon={Cpu}/>
      {known("hardware")&&native?.system?.architecture&&<IconRow label="Architecture" value={native.system.architecture}/>}
      {known("hardware")&&native?.system?.uefi!=null&&<IconRow label="Boot mode" value={native.system.uefi?"UEFI":"Legacy"}/>}
      <IconRow label="Memory" value={overview.availability?.memory===false?"—":shown(value("totals",overview.memoryPercent),"%")} icon={MemoryStick}/>
      {known("totals")&&overview.availability?.memory!==false&&numeric(overview.memoryPercent)&&<ProgressBar value={overview.memoryPercent}/>}
      <small>{shown(value("totals",overview.memoryUsed))} / {shown(value("totals",overview.memoryTotal))} used (apps)</small>
      <small>Available {shown(value("totals",overview.memoryAvailable))} · Cache {shown(value("totals",overview.memoryCache))} · Free {shown(value("totals",overview.memoryFree))}</small>
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Parity" />
      {freshness("storage")}
      <IconRow label="Parity status" value={parityStatus.toLowerCase()==="completed"&&numeric(parity?.errors)?parityStatus+" ("+parity.errors+" errors)":shown(parityStatus)} icon={Activity}/>
      {(parity?.running||parityStatus.toLowerCase()==="running")&&<>
        <IconRow label="Progress" value={shown(parity?.progress,"%")} icon={Gauge}/>
        {numeric(parity?.progress)&&<ProgressBar value={parity.progress}/>}
        <IconRow label="Speed" value={shown(parityCheck?.speed)} icon={HardDrive}/>
        <IconRow label="Errors" value={shown(parity?.errors)} icon={CircleX}/>
      </>}
      <IconRow label="Last run" value={formatRelativeDaysAgo(parityCheck?.date??"")} icon={Activity}/>
      <IconRow label="Duration" value={shown(parityCheck?.duration)} icon={Gauge}/>
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Interface"/>
      {freshness("hardware","network")}
      {interfaces===null||interfaces===undefined?<small>Interface telemetry not available from this server.</small>:interfaces.length===0?<small>No interfaces reported.</small>:<>
        {primary.map(data=><InterfaceRow key={data.name} data={data}/>)}
        {secondary.length>0&&<details className="dashboard-details"><summary>Virtual interfaces ({secondary.length})</summary>{secondary.map(data=><InterfaceRow key={data.name} data={data}/>)}</details>}
      </>}
      {accessUrls.length>0&&<details className="dashboard-details"><summary>Access URLs ({accessUrls.length})</summary>
        {accessUrls.map((url,index)=><div key={url.type+url.name+index} className="list-item">
          <strong>{url.type} · {url.name}</strong>
          {[...new Set([url.ipv4,url.ipv6].filter(value=>value&&value!=="-"))].map(value=><div key={value}><UrlValue value={value}/></div>)}
        </div>)}
      </details>}
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Power"/>
      {freshness("hardware","power")}
      {cpu?.packagePowerW!=null&&<IconRow label="CPU package power" value={shown(Math.round(cpu.packagePowerW)," W")} icon={Zap}/>}
      {upsDevices.map(device=><div key={device.id} className="list-item">
        <div className="row"><strong>{device.model||device.name}</strong>{present(device.status)?<StatusPill status={device.status.toLowerCase().includes("online")?"running":"stopped"} label={device.status}/>:<small>Status unavailable</small>}</div>
        <div className="array-grid">
          <IconRow label="Battery" value={shown(device.batteryLevel,"%")} icon={Gauge}/>
          <IconRow label="Runtime" value={numeric(device.estimatedRuntimeSeconds)?formatUpsRuntime(device.estimatedRuntimeSeconds):"—"} icon={Activity}/>
          <IconRow label="Health" value={shown(device.batteryHealth)} icon={CircleX}/>
        </div>
        <IconRow label="Load" value={shown(device.loadPercentage,"%")} icon={Cpu}/>
        {numeric(device.loadPercentage)&&<ProgressBar value={device.loadPercentage}/>}
        <div className="array-grid"><IconRow label="Input" value={shown(device.inputVoltage," V")} icon={Network}/><IconRow label="Output" value={shown(device.outputVoltage," V")} icon={Network}/></div>
      </div>)}
      {!upsDevices.length&&cpu?.packagePowerW==null&&<small>{powerAvailable?"No power telemetry available.":"Power telemetry unavailable."}</small>}
    </FrostedCard>

    {locations!=null&&<FrostedCard className="dashboard-disk-locations">
      <SectionHeader title="Disk Location"/>
      {freshness("locations")}
      {locations.length===0&&<small>No configured location groups.</small>}
      {locations.map(group=><div key={group.id} className="list-item">
        <strong>{group.name}</strong>
        <div className="dashboard-trays">{(group.trays??[]).map(slot=><div key={slot.tray} className="dashboard-tray" title={slot.model+" "+slot.device}>
          <HardDrive size={16} aria-hidden="true"/><strong>Tray {slot.tray}</strong><small>{slot.device||"Unknown device"}</small><small>{slot.model}</small>{slot.status&&<small>{slot.status}</small>}
        </div>)}</div>
        {(group.trays??[]).length===0&&<small>No allocated trays reported.</small>}
      </div>)}
      <small>Configured locations from Disk Location metadata.</small>
    </FrostedCard>}

    <FrostedCard>
      <SectionHeader title="GPU"/>
      {freshness("hardware")}
      {gpu==null?<small>GPU inventory unavailable.</small>:gpu.length===0?<small>No GPUs reported by the native API.</small>:gpu.map((gpu,index)=><div key={gpu.id||index} className="list-item"><IconRow label={gpu.vendor||"GPU"} value={describe(gpu.type,gpu.product)||"Unknown model"} icon={Monitor}/></div>)}
      <small className="dashboard-note">Live GPU utilisation is not exposed by the native inventory API.</small>
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Users"/>
      {freshness("users")}
      {known("users")&&native?.apiIdentity&&<IconRow label="API identity" value={native.apiIdentity} icon={Users}/>}
      <small>User inventory is not available through the native API.</small>
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Containers & VMs"/>
      {freshness("docker","vms")}
      <button type="button" className="dashboard-link-row" onClick={()=>onNavigate("docker")}><Boxes size={18}/> <strong>Containers</strong><span>{dockerSummary&&numeric(dockerSummary.running)&&numeric(dockerSummary.stopped)?dockerSummary.running+" running / "+dockerSummary.stopped+" stopped":"—"}</span></button>
      <button type="button" className="dashboard-link-row" onClick={()=>onNavigate("vms")}><Monitor size={18}/> <strong>VMs</strong><span>{vmSummary&&numeric(vmSummary.running)&&numeric(vmSummary.stopped)?vmSummary.running+" running / "+vmSummary.stopped+" stopped":"—"}</span></button>
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Notifications" right={numeric(unread?.total)?<BadgePill value={unread.total}/>:undefined}/>
      {freshness("notifications")}
      {(notificationsAvailable||unread)&&<div className="array-grid">
        <IconRow label="Alerts" value={shown(unread?.alert)} icon={CircleX}/>
        <IconRow label="Warnings" value={shown(unread?.warning)} icon={Thermometer}/>
        <IconRow label="Info" value={shown(unread?.info)} icon={Activity}/>
      </div>}
      {notificationsAvailable?<>{notifications.map(item=><div key={item.id} className="notification">
        <div className="row notification-top"><div className="notification-title-wrap">
          {item.type==="alert"?<CircleX size={16} className="notification-icon alert" aria-hidden/>:item.type==="warning"?<BellRing size={16} className="notification-icon warning" aria-hidden/>:<Bell size={16} className="notification-icon info" aria-hidden/>}
          <strong>{item.title}</strong></div>
          <button className="icon-button notification-archive" type="button" disabled={!canArchive||!present(item.id)||archivingNotificationId===item.id} onClick={()=>onArchiveNotification(item.id)} aria-label={"Archive notification "+item.title} title="Archive notification"><Archive size={14}/></button>
        </div><span>{item.category} - {present(item.date)&&Number.isFinite(Date.parse(item.date))?new Date(item.date).toLocaleDateString():"—"}</span><p>{item.snippet}</p>
      </div>)}
      {unread?.total==null&&<small>Notification counts unavailable.</small>}
      {notifications.length===0&&unread?.total===0&&<small>No active warnings/alerts.</small>}
      {notifications.length===0&&numeric(unread?.total)&&unread.total>0&&<small>Unread notifications exist, but details could not be loaded yet.</small>}</>:<small>Notification information unavailable.</small>}
    </FrostedCard>
  </div>
  );
}
