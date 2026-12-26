import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Activity, Archive, Bell, BellRing, CircleX, Cpu, Gauge, HardDrive, LayoutGrid, MemoryStick, Network, Thermometer, Server, CircuitBoard, Monitor, Users, Zap, Boxes } from "lucide-react";
import { formatRelativeDaysAgo, formatUnraidLine, formatUpsRuntime } from "../../lib/ui";
import type { Overview, DockerData, VmsData, Tab, NativeDashboard, OverviewSections } from "../../types";
import { BadgePill } from "../BadgePill";
import { FrostedCard } from "../FrostedCard";
import { IconRow } from "../IconRow";
import { ProgressBar } from "../ProgressBar";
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

const SECTION_LABELS:Record<string,string>={identity:"Identity",totals:"Totals",storage:"Storage",hardware:"Hardware",cores:"Logical CPUs",network:"Access URLs",notifications:"Notifications",power:"UPS",docker:"Docker",vms:"VMs",users:"Users",case:"Case",locations:"Disk locations",board:"Board",interfaces:"Interfaces",gpu:"GPU",package:"CPU package",uptime:"Server uptime"};

function ageLabel(seconds: number): string {
  if(seconds < 60) return `${seconds}s`;
  if(seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if(seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

// The card shows the oldest real sample among the sections it displays.
// A missing section never has a synthetic timestamp; its fields stay
// unavailable. The age slot is always reserved, even while empty.
function CardFreshness({sections, keys, now}:{sections:OverviewSections|undefined;keys:string[];now:number}){
  const samples=keys.flatMap(key=>{
    const ts=sections?.[key]?.updatedAt;
    return numeric(ts)&&Number.isFinite(new Date(ts).getTime())?[{key,ts}]:[];
  });
  const staticKeys=new Set(["hardware","board","case","gpu"]);
  const dynamic=samples.filter(sample=>!staticKeys.has(sample.key));
  const oldest=dynamic.length?Math.min(...dynamic.map(sample=>sample.ts)):null;
  const hasSample=samples.length>0;
  const seconds=oldest===null?null:Math.max(0,Math.floor((now-oldest)/1000));
  const old=seconds!==null&&now-oldest!>10_000;
  const detail=keys.map(key=>{
    const ts=samples.find(sample=>sample.key===key)?.ts;
    return `${SECTION_LABELS[key]??key}: ${ts!==undefined?new Date(ts).toLocaleString():sections?.[key]?.state==="loading"?"Loading":"Unavailable"}`;
  }).join("\n");
  const text=old?`Refreshed ${ageLabel(seconds)} ago`:!hasSample?
    keys.some(key=>sections?.[key]?.state==="loading")?"Loading…":"Unavailable":"";
  return <small className="dashboard-card-age" data-state={old?"aged":!hasSample?"unsampled":"fresh"} title={detail}>
    {text}{old&&<time dateTime={new Date(oldest!).toISOString()} aria-hidden="true"/>}
  </small>;
}

function SensorAge({sample,now}:{sample:number|null;now:number}){
  const stale=sample!==null&&now-sample>10_000;
  return <small className="dashboard-sensor-age" data-state={stale?"aged":"fresh"} title={sample===null?"Unavailable":"Refreshed "+new Date(sample).toLocaleString()}>{stale?ageLabel(Math.floor((now-sample!)/1000))+" ago":""}</small>;
}
function DashboardHeader({title,keys,sections,now,right}:{title:string;keys:string[];sections:OverviewSections|undefined;now:number;right?:ReactNode}){
  return <div className="section-header dashboard-card-header">
    <div className="dashboard-card-heading"><h2>{title}</h2>{right}</div>
    <CardFreshness sections={sections} keys={keys} now={now}/>
  </div>;
}
const describe = (...parts:(string|undefined)[])=>parts.filter(Boolean).join(" ");

function InterfaceRow({ data }: { data: NonNullable<NativeDashboard["interfaces"]>[number] }) {
  return <div className="list-item dashboard-interface">
    <div className="row"><strong>{data.name}{data.primary?" · Primary":""}</strong><small>{shown(data.state)}</small></div>
    <small>{[numeric(data.speedMbps)?data.speedMbps+" Mb/s":null,data.duplex,numeric(data.mtu)?"MTU "+data.mtu:null].filter(Boolean).join(" · ")||"Link details unavailable"}</small>
    {Array.isArray(data.ipv4)&&data.ipv4.length>0&&<small>{data.ipv4.join(" · ")}</small>}
  </div>;
}

// Use fixed card slots rather than measuring column heights. Changing a
// card's content can only move cards below it, never rebalance the columns.
const columnBreakpoints=["(min-width: 740px)","(min-width: 1100px)","(min-width: 1700px)"];
function dashboardColumnCount(){
  return 1+columnBreakpoints.filter(query=>window.matchMedia(query).matches).length;
}
function subscribeColumns(onChange:()=>void){
  const queries=columnBreakpoints.map(query=>window.matchMedia(query));
  queries.forEach(query=>query.addEventListener("change",onChange));
  return ()=>queries.forEach(query=>query.removeEventListener("change",onChange));
}

export function OverviewTab({ overview, coresExpanded, onCoresExpandedChange, docker, vms, onNavigate, canWriteControls, archivingNotificationId, onArchiveNotification }: OverviewTabProps) {
  const columnCount=useSyncExternalStore(subscribeColumns,dashboardColumnCount,()=>1);
  const sections=overview.sections;
  const known=(key:string)=>!sections||sections[key]?.updatedAt!=null;
  const value=(key:string,v:unknown)=>known(key)?v:null;
  const detailKey=(key:string)=>sections?.[key]?key:"hardware";
  const detailKnown=(key:string)=>known(detailKey(key));
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    const timer=window.setInterval(()=>setNow(Date.now()),1000);
    return ()=>window.clearInterval(timer);
  },[]);
  const header=(title:string,keys:string[],right?:ReactNode)=><DashboardHeader title={title} keys={[...new Set(keys)]} sections={sections} now={now} right={right}/>;
  const native=overview.dashboard;
  const interfaces=detailKnown("interfaces")&&Array.isArray(native?.interfaces)?native.interfaces:null;
  const visibleInterfaces=interfaces?.filter(row=>row.primary||row.virtual!==true||/^bond[0-9]+$/.test(row.name))??[];
  const uptimeKey=sections?.uptime?"uptime":"hardware";
  const cpu=(known("hardware")||detailKnown("board")||detailKnown("package"))?native?.cpu:undefined;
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
  const gpu=detailKnown("gpu")&&Array.isArray(native?.gpu)?native.gpu:null;
  const locations=Array.isArray(native?.diskLocations)?native.diskLocations:null;
  // Section controls remain independently safe even while other data is loading.
  const canArchive=canWriteControls&&(!sections||sections.notifications?.state==="ready")&&notificationsAvailable;
  const cards=[
    <FrostedCard key="server" className="dashboard-server">
      {header("Server",["identity","storage",uptimeKey])}
      <div className="dashboard-server-identity">
        {detailKnown("case")&&native?.caseImage?<img className="dashboard-server-image" src={native.caseImage} alt="Configured server case" />:<Server className="dashboard-server-generic" size={64} aria-hidden="true"/>}
        <div><strong>{(known("identity")&&present(overview.serverName)?overview.serverName:undefined)||(known("hardware")&&present(overview.hostname)?overview.hostname:undefined)||"Unraid"}</strong>{known("hardware")&&present(overview.hostname)&&overview.hostname!==overview.serverName&&<small>{overview.hostname}</small>}<small>{formatUnraidLine(known("hardware")?overview.osDistro??"":"",known("identity")?overview.licenseType??"":"",known("identity")?overview.unraidVersion??"":"")}</small></div>
      </div>
      <IconRow label="Uptime" value={shown(value(uptimeKey,overview.uptime))} icon={Activity}/>
      <IconRow label="Array" value={shown(value("storage",overview.arrayState))} icon={HardDrive}/>
      <IconRow label="Used" value={shown(value("storage",overview.arrayUsed))} icon={Gauge}/>
      {known("storage")&&numeric(overview.arrayUsagePercent)&&<ProgressBar value={overview.arrayUsagePercent}/>}
      <small>{shown(value("storage",overview.arrayFree))} free of {shown(value("storage",overview.arrayTotal))}</small>
    </FrostedCard>,

    <FrostedCard key="motherboard">
      {header("Motherboard",["hardware",detailKey("board")])}
      <IconRow label="Model" value={shown(value("hardware",overview.motherboard))} icon={CircuitBoard}/>
      {detailKnown("board")&&native?.board?.version&&<IconRow label="Revision" value={native.board.version}/>}
      {detailKnown("board")&&native?.system?.manufacturer&&<IconRow label="System" value={describe(native.system.manufacturer,native.system.model)}/>}
      {detailKnown("board")&&native?.board?.memorySlots!=null&&<IconRow label="Memory slots" value={shown(native.board.memorySlots)}/>}
      {detailKnown("board")&&native?.board?.maximumMemory&&<IconRow label="Maximum memory" value={native.board.maximumMemory}/>}
    </FrostedCard>,

    <FrostedCard key="processor" className="dashboard-processor">
      {header("Processor",["totals",...(coresExpanded?["cores"]:[])])}
      <strong className="dashboard-processor-name">{shown(value("hardware",overview.cpuModel))}</strong>
      <IconRow label="CPU" value={overview.availability?.cpu===false?"—":shown(value("totals",overview.cpuPercent),"%")} icon={Cpu}/>
      {known("totals")&&overview.availability?.cpu!==false&&numeric(overview.cpuPercent)&&<ProgressBar value={overview.cpuPercent}/>}
      <small>{shown(value("hardware",numeric(overview.cpuCores)&&overview.cpuCores>0?overview.cpuCores:null))} cores / {shown(value("hardware",numeric(overview.cpuThreads)&&overview.cpuThreads>0?overview.cpuThreads:null))} threads · {known("hardware")&&numeric(overview.cpuSpeedGhz)&&overview.cpuSpeedGhz>0?overview.cpuSpeedGhz.toFixed(2)+" GHz":"clock unavailable"}</small>
      {detailKnown("board")&&cpu?.socket&&<IconRow label="Socket" value={cpu.socket}/>}
      {detailKnown("package")&&cpu?.packageTempC!=null&&<IconRow label="Package temperature" value={<span className="dashboard-sensor-value"><span>{shown(cpu.packageTempC," °C")}</span><SensorAge sample={sections?.[detailKey("package")]?.updatedAt??null} now={now}/></span>} icon={Thermometer}/>}
      <details className="dashboard-details" open={coresExpanded} onToggle={event=>onCoresExpandedChange(event.currentTarget.open)}>
        <summary>Logical CPUs{loads.length?` (${loads.length})`:known("hardware")&&numeric(overview.cpuThreads)&&overview.cpuThreads>0?` (${overview.cpuThreads})`:""}</summary>
        {coresExpanded&&<>
        {loads.length?<div className="dashboard-core-grid">{loads.map((load,index)=><div className="dashboard-core" key={index}>
          <small>CPU {index} · {shown(load,"%")}</small>{numeric(load)&&<ProgressBar value={load}/>}
        </div>)}</div>:<small>{sections?.cores?.state==="unavailable"?"Logical CPU telemetry unavailable.":sections?.cores?.state==="ready"?"No logical CPU telemetry reported.":"Loading logical CPU telemetry…"}</small>}</>}
      </details>
    </FrostedCard>,

    <FrostedCard key="system" className="overview-usage">
      {header("System",["totals"])}
      <IconRow label="Kernel" value={shown(value("hardware",overview.kernelVersion))} icon={Cpu}/>
      {detailKnown("board")&&native?.system?.architecture&&<IconRow label="Architecture" value={native.system.architecture}/>}
      {detailKnown("board")&&native?.system?.uefi!=null&&<IconRow label="Boot mode" value={native.system.uefi?"UEFI":"Legacy"}/>}
      <IconRow label="Memory" value={overview.availability?.memory===false?"—":shown(value("totals",overview.memoryPercent),"%")} icon={MemoryStick}/>
      {known("totals")&&overview.availability?.memory!==false&&numeric(overview.memoryPercent)&&<ProgressBar value={overview.memoryPercent}/>}
      <small>{shown(value("totals",overview.memoryUsed))} / {shown(value("totals",overview.memoryTotal))} used (apps)</small>
      <small>Available {shown(value("totals",overview.memoryAvailable))} · Cache {shown(value("totals",overview.memoryCache))} · Free {shown(value("totals",overview.memoryFree))}</small>
    </FrostedCard>,

    <FrostedCard key="parity">
      {header("Parity",["storage"])}
      <IconRow label="Parity status" value={parityStatus.toLowerCase()==="completed"&&numeric(parity?.errors)?parityStatus+" ("+parity.errors+" errors)":shown(parityStatus)} icon={Activity}/>
      {(parity?.running||parityStatus.toLowerCase()==="running")&&<>
        <IconRow label="Progress" value={shown(parity?.progress,"%")} icon={Gauge}/>
        {numeric(parity?.progress)&&<ProgressBar value={parity.progress}/>}
        <IconRow label="Speed" value={shown(parityCheck?.speed)} icon={HardDrive}/>
        <IconRow label="Errors" value={shown(parity?.errors)} icon={CircleX}/>
      </>}
      <IconRow label="Last run" value={formatRelativeDaysAgo(parityCheck?.date??"")} icon={Activity}/>
      <IconRow label="Duration" value={shown(parityCheck?.duration)} icon={Gauge}/>
    </FrostedCard>,

    <FrostedCard key="interface">
      {header("Interface",[detailKey("interfaces"),"network"])}
      {interfaces===null||interfaces===undefined?<small>Interface telemetry not available from this server.</small>:visibleInterfaces.length===0?<small>No physical interfaces reported by Unraid API.</small>:<>
        {visibleInterfaces.map(data=><InterfaceRow key={data.name} data={data}/>)}
      </>}
      {accessUrls.length>0&&<details className="dashboard-details"><summary>Access URLs ({accessUrls.length})</summary>
        {accessUrls.map((url,index)=><div key={url.type+url.name+index} className="list-item">
          <strong>{url.type} · {url.name}</strong>
          {[...new Set([url.ipv4,url.ipv6].filter(value=>value&&value!=="-"))].map(value=><div key={value}><UrlValue value={value}/></div>)}
        </div>)}
      </details>}
    </FrostedCard>,

    <FrostedCard key="power">
      {header("Power",[detailKey("package"),"power"])}
      {detailKnown("package")&&cpu?.packagePowerW!=null&&<IconRow label="CPU package power" value={shown(Math.round(cpu.packagePowerW)," W")} icon={Zap}/>}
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
    </FrostedCard>,

    locations!=null&&<FrostedCard key="disk-locations" className="dashboard-disk-locations">
      {header("Disk Location",["hardware"])}
      {locations.length===0&&<small>No configured location groups.</small>}
      {locations.map(group=><div key={group.id} className="list-item">
        <strong>{group.name}</strong>
        <div className="dashboard-trays">{(group.trays??[]).map(slot=><div key={slot.tray} className="dashboard-tray" title={slot.model+" "+slot.device}>
          <HardDrive size={16} aria-hidden="true"/><strong>Tray {slot.tray}</strong><small>{slot.device||"Unknown device"}</small><small>{slot.model}</small>{slot.status&&<small>{slot.status}</small>}
        </div>)}</div>
        {(group.trays??[]).length===0&&<small>No allocated trays reported.</small>}
      </div>)}
      <small>Configured locations from Disk Location metadata.</small>
    </FrostedCard>,

    <FrostedCard key="gpu">
      {header("GPU",[detailKey("gpu")])}
      {gpu==null?<small>GPU inventory unavailable.</small>:gpu.length===0?<small>No GPUs reported by the native API.</small>:gpu.map((gpu,index)=><div key={gpu.id||index} className="list-item"><IconRow label={gpu.vendor||"GPU"} value={describe(gpu.type,gpu.product)||"Unknown model"} icon={Monitor}/></div>)}
      <small className="dashboard-note">Live GPU utilisation is not exposed by the native inventory API.</small>
    </FrostedCard>,

    <FrostedCard key="users">
      {header("Users",["users"])}
      {known("users")&&native?.apiIdentity&&<IconRow label="API identity" value={native.apiIdentity} icon={Users}/>}
      <small>User inventory is not available through the native API.</small>
    </FrostedCard>,

    <FrostedCard key="containers">
      {header("Docker & VMs",["docker","vms"])}
      <button type="button" className="dashboard-link-row" onClick={()=>onNavigate("docker")}><Boxes size={18}/> <strong>Docker</strong><span>{dockerSummary&&numeric(dockerSummary.running)&&numeric(dockerSummary.stopped)?dockerSummary.running+" running / "+dockerSummary.stopped+" stopped":"—"}</span></button>
      <button type="button" className="dashboard-link-row" onClick={()=>onNavigate("vms")}><Monitor size={18}/> <strong>VMs</strong><span>{vmSummary&&numeric(vmSummary.running)&&numeric(vmSummary.stopped)?vmSummary.running+" running / "+vmSummary.stopped+" stopped":"—"}</span></button>
    </FrostedCard>,

    <FrostedCard key="notifications">
      {header("Notifications",["notifications"],numeric(unread?.total)?<BadgePill value={unread.total}/>:undefined)}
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
    </FrostedCard>,
  ];
  return (
    <div className="overview-grid native-dashboard" style={{gridTemplateColumns:`repeat(${columnCount}, minmax(0, 1fr))`}}>
      {Array.from({length:columnCount},(_,column)=><div className="dashboard-column" key={column}>
        {cards.filter((_,index)=>index%columnCount===column)}
      </div>)}
    </div>
  );
}
