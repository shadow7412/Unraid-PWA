import { Activity, Archive, Bell, BellRing, CircleX, Cpu, Gauge, HardDrive, LayoutGrid, MemoryStick, Network, Thermometer, Server, CircuitBoard, Monitor, Users, Zap, Boxes } from "lucide-react";
import { formatRelativeDaysAgo, formatUnraidLine, formatUpsRuntime } from "../../lib/ui";
import type { Overview, DockerData, VmsData, Tab, NativeDashboard } from "../../types";
import { BadgePill } from "../BadgePill";
import { FrostedCard } from "../FrostedCard";
import { IconRow } from "../IconRow";
import { ProgressBar } from "../ProgressBar";
import { SectionHeader } from "../SectionHeader";
import { StatusPill } from "../StatusPill";
import { UrlValue } from "./UrlValue";

type OverviewTabProps = {
  overview: Overview;
  docker: DockerData | null;
  vms: VmsData | null;
  onNavigate: (tab: Tab) => void;
  canWriteControls: boolean;
  archivingNotificationId: string | null;
  onArchiveNotification: (notificationId: string) => void;
};
const shown = (v:unknown,unit=""):string => v===null||v===undefined||v===""?"—":String(v)+unit;
const describe = (...parts:(string|undefined)[])=>parts.filter(Boolean).join(" ");

function InterfaceRow({ data }: { data: NonNullable<NativeDashboard["interfaces"]>[number] }) {
  return <div className="list-item dashboard-interface">
    <div className="row"><strong>{data.name}{data.primary?" · Primary":""}</strong><small>{shown(data.state)}</small></div>
    <small>{[data.speedMbps!==null?data.speedMbps+" Mb/s":null,data.duplex,data.mtu!==null?"MTU "+data.mtu:null].filter(Boolean).join(" · ")||"Link details unavailable"}</small>
    {data.ipv4.length>0&&<small>{data.ipv4.join(" · ")}</small>}
  </div>;
}

export function OverviewTab({ overview, docker, vms, onNavigate, canWriteControls, archivingNotificationId, onArchiveNotification }: OverviewTabProps) {
  const native=overview.dashboard;
  const interfaces=native?.interfaces;
  const primary=interfaces?.filter(row=>row.primary||!row.virtual)??[];
  const secondary=interfaces?.filter(row=>!row.primary&&row.virtual)??[];
  const cpu=native?.cpu;
  const upsDevices=overview.ups?.devices??[];
  const detailState=overview.detailsState;
  const notificationsAvailable=overview.availability?.notifications!==false;
  const powerAvailable=overview.availability?.power!==false;
  const dockerSummary=overview.dockerSummary??docker?.summary;
  const vmSummary=overview.vmSummary??vms?.summary;
  return (
  <div className="overview-grid native-dashboard">
    {detailState&&detailState!=="ready"&&<p className="dashboard-note" role="status">{detailState==="loading"?"Loading additional telemetry…":detailState==="stale"?"Additional telemetry may be stale.":"Additional telemetry unavailable."}</p>}
    <FrostedCard className="dashboard-server">
      <SectionHeader title="Server" />
      <div className="dashboard-server-identity">
        {native?.caseImage?<img className="dashboard-server-image" src={native.caseImage} alt="Configured server case" />:<Server className="dashboard-server-generic" size={64} aria-hidden="true"/>}
        <div><strong>{overview.serverName||overview.hostname||"Unraid"}</strong>{overview.hostname&&overview.hostname!==overview.serverName&&overview.serverName&&<small>{overview.hostname}</small>}<small>{formatUnraidLine(overview.osDistro, overview.licenseType, overview.unraidVersion)}</small></div>
      </div>
      <IconRow label="Uptime" value={shown(overview.uptime)} icon={Activity}/>
      <IconRow label="Array" value={shown(overview.arrayState)} icon={HardDrive}/>
      <IconRow label="Used" value={shown(overview.arrayUsed)} icon={Gauge}/>
      {overview.arrayUsed&&<ProgressBar value={overview.arrayUsagePercent}/>}
      <small>{shown(overview.arrayFree)} free of {shown(overview.arrayTotal)}</small>
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Motherboard"/>
      <IconRow label="Model" value={shown(overview.motherboard)} icon={CircuitBoard}/>
      {native?.board.version&&<IconRow label="Revision" value={native.board.version}/>}
      {native?.system.manufacturer&&<IconRow label="System" value={describe(native.system.manufacturer,native.system.model)}/>}
      {native?.board.memorySlots!=null&&<IconRow label="Memory slots" value={shown(native.board.memorySlots)}/>}
      {native?.board.maximumMemory&&<IconRow label="Maximum memory" value={native.board.maximumMemory}/>}
    </FrostedCard>

    <FrostedCard className="dashboard-processor">
      <SectionHeader title="Processor"/>
      <strong className="dashboard-processor-name">{shown(overview.cpuModel)}</strong>
      <IconRow label="CPU" value={overview.availability?.cpu===false?"—":shown(overview.cpuPercent,"%")} icon={Cpu}/>
      {overview.availability?.cpu!==false&&Number.isFinite(overview.cpuPercent)&&<ProgressBar value={overview.cpuPercent}/>}
      <small>{shown(overview.cpuCores>0?overview.cpuCores:null)} cores / {shown(overview.cpuThreads>0?overview.cpuThreads:null)} threads · {overview.cpuSpeedGhz?overview.cpuSpeedGhz.toFixed(2)+" GHz":"clock unavailable"}</small>
      {cpu?.socket&&<IconRow label="Socket" value={cpu.socket}/>}
      {cpu?.packageTempC!=null&&<IconRow label="Package temperature" value={shown(cpu.packageTempC," °C")} icon={Thermometer}/>}
      {cpu?.logicalLoads.length ? <details className="dashboard-details">
        <summary>Logical CPUs ({cpu.logicalLoads.length})</summary>
        <div className="dashboard-core-grid">{cpu.logicalLoads.map((load,index)=><div className="dashboard-core" key={index}>
          <small>CPU {index} · {shown(load,"%")}</small>{load!==null&&<ProgressBar value={load}/>}
        </div>)}</div>
      </details> : null}
    </FrostedCard>

    <FrostedCard className="overview-usage">
      <SectionHeader title="System"/>
      <IconRow label="Kernel" value={shown(overview.kernelVersion)} icon={Cpu}/>
      {native?.system.architecture&&<IconRow label="Architecture" value={native.system.architecture}/>}
      {native?.system.uefi!=null&&<IconRow label="Boot mode" value={native.system.uefi?"UEFI":"Legacy"}/>}
      <IconRow label="Memory" value={overview.availability?.memory===false?"—":shown(overview.memoryPercent,"%")} icon={MemoryStick}/>
      {overview.availability?.memory!==false&&Number.isFinite(overview.memoryPercent)&&<ProgressBar value={overview.memoryPercent}/>}
      <small>{shown(overview.memoryUsed)} / {shown(overview.memoryTotal)} used (apps)</small>
      <small>Available {shown(overview.memoryAvailable)} · Cache {shown(overview.memoryCache)} · Free {shown(overview.memoryFree)}</small>
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Parity" />
      <IconRow label="Parity status" value={overview.parity.status.toLowerCase()==="completed"?overview.parity.status+" ("+overview.parity.errors+" errors)":overview.parity.status} icon={Activity}/>
      {(overview.parity.running||overview.parity.status.toLowerCase()==="running")&&<>
        <IconRow label="Progress" value={shown(overview.parity.progress,"%")} icon={Gauge}/>
        <ProgressBar value={overview.parity.progress}/>
        <IconRow label="Speed" value={shown(overview.lastParityCheck.speed)} icon={HardDrive}/>
        <IconRow label="Errors" value={shown(overview.parity.errors)} icon={CircleX}/>
      </>}
      <IconRow label="Last run" value={formatRelativeDaysAgo(overview.lastParityCheck.date)} icon={Activity}/>
      <IconRow label="Duration" value={shown(overview.lastParityCheck.duration)} icon={Gauge}/>
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Interface"/>
      {interfaces===null||interfaces===undefined?<small>Interface telemetry not available from this server.</small>:interfaces.length===0?<small>No interfaces reported.</small>:<>
        {primary.map(data=><InterfaceRow key={data.name} data={data}/>)}
        {secondary.length>0&&<details className="dashboard-details"><summary>Virtual interfaces ({secondary.length})</summary>{secondary.map(data=><InterfaceRow key={data.name} data={data}/>)}</details>}
      </>}
      {(overview.accessUrls??[]).length>0&&<details className="dashboard-details"><summary>Access URLs ({(overview.accessUrls??[]).length})</summary>
        {(overview.accessUrls??[]).map((url,index)=><div key={url.type+url.name+index} className="list-item">
          <strong>{url.type} · {url.name}</strong>
          {[...new Set([url.ipv4,url.ipv6].filter(value=>value&&value!=="-"))].map(value=><div key={value}><UrlValue value={value}/></div>)}
        </div>)}
      </details>}
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Power"/>
      {cpu?.packagePowerW!=null&&<IconRow label="CPU package power" value={shown(Math.round(cpu.packagePowerW)," W")} icon={Zap}/>}
      {upsDevices.map(device=><div key={device.id} className="list-item">
        <div className="row"><strong>{device.model||device.name}</strong><StatusPill status={device.status.toLowerCase().includes("online")?"running":"stopped"} label={device.status.toLowerCase().includes("online")?"active":"not active"}/></div>
        <div className="array-grid">
          <IconRow label="Battery" value={shown(device.batteryLevel,"%")} icon={Gauge}/>
          <IconRow label="Runtime" value={formatUpsRuntime(device.estimatedRuntimeSeconds)} icon={Activity}/>
          <IconRow label="Health" value={shown(device.batteryHealth)} icon={CircleX}/>
        </div>
        <IconRow label="Load" value={shown(device.loadPercentage,"%")} icon={Cpu}/>
        <ProgressBar value={Math.max(0,Math.min(100,device.loadPercentage))}/>
        <div className="array-grid"><IconRow label="Input" value={shown(device.inputVoltage," V")} icon={Network}/><IconRow label="Output" value={shown(device.outputVoltage," V")} icon={Network}/></div>
      </div>)}
      {!upsDevices.length&&cpu?.packagePowerW==null&&<small>{powerAvailable?"No power telemetry available.":"Power telemetry unavailable."}</small>}
    </FrostedCard>

    {native?.diskLocations!=null&&<FrostedCard className="dashboard-disk-locations">
      <SectionHeader title="Disk Location"/>
      {native.diskLocations.length===0&&<small>No configured location groups.</small>}
      {native.diskLocations.map(group=><div key={group.id} className="list-item">
        <strong>{group.name}</strong>
        <div className="dashboard-trays">{group.trays.map(slot=><div key={slot.tray} className="dashboard-tray" title={slot.model+" "+slot.device}>
          <HardDrive size={16} aria-hidden="true"/><strong>Tray {slot.tray}</strong><small>{slot.device||"Unknown device"}</small><small>{slot.model}</small>{slot.status&&<small>{slot.status}</small>}
        </div>)}</div>
        {group.trays.length===0&&<small>No allocated trays reported.</small>}
      </div>)}
      <small>Configured locations from Disk Location metadata.</small>
    </FrostedCard>}

    <FrostedCard>
      <SectionHeader title="GPU"/>
      {native?.gpu==null?<small>GPU inventory unavailable.</small>:native.gpu.length===0?<small>No GPUs reported by the native API.</small>:native.gpu.map((gpu,index)=><div key={gpu.id||index} className="list-item"><IconRow label={gpu.vendor||"GPU"} value={describe(gpu.type,gpu.product)||"Unknown model"} icon={Monitor}/></div>)}
      <small className="dashboard-note">Live GPU utilisation is not exposed by the native inventory API.</small>
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Users"/>
      {native?.apiIdentity&&<IconRow label="API identity" value={native.apiIdentity} icon={Users}/>}
      <small>User inventory is not available through the native API.</small>
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Containers & VMs"/>
      <button type="button" className="dashboard-link-row" onClick={()=>onNavigate("docker")}><Boxes size={18}/> <strong>Containers</strong><span>{dockerSummary?dockerSummary.running+" running / "+dockerSummary.stopped+" stopped":"—"}</span></button>
      <button type="button" className="dashboard-link-row" onClick={()=>onNavigate("vms")}><Monitor size={18}/> <strong>VMs</strong><span>{vmSummary?vmSummary.running+" running / "+vmSummary.stopped+" stopped":"—"}</span></button>
    </FrostedCard>

    <FrostedCard>
      <SectionHeader title="Notifications" right={notificationsAvailable?<BadgePill value={overview.unreadNotifications.total}/>:undefined}/>
      {notificationsAvailable?<><div className="array-grid">
        <IconRow label="Alerts" value={shown(overview.unreadNotifications.alert)} icon={CircleX}/>
        <IconRow label="Warnings" value={shown(overview.unreadNotifications.warning)} icon={Thermometer}/>
        <IconRow label="Info" value={shown(overview.unreadNotifications.info)} icon={Activity}/>
      </div>
      {overview.notifications.map(item=><div key={item.id} className="notification">
        <div className="row notification-top"><div className="notification-title-wrap">
          {item.type==="alert"?<CircleX size={16} className="notification-icon alert" aria-hidden/>:item.type==="warning"?<BellRing size={16} className="notification-icon warning" aria-hidden/>:<Bell size={16} className="notification-icon info" aria-hidden/>}
          <strong>{item.title}</strong></div>
          <button className="icon-button notification-archive" type="button" disabled={!canWriteControls||detailState==="stale"||archivingNotificationId===item.id} onClick={()=>onArchiveNotification(item.id)} aria-label={"Archive notification "+item.title} title="Archive notification"><Archive size={14}/></button>
        </div><span>{item.category} - {new Date(item.date).toLocaleDateString()}</span><p>{item.snippet}</p>
      </div>)}
      {overview.notifications.length===0&&overview.unreadNotifications.total===0&&<small>No active warnings/alerts.</small>}
      {overview.notifications.length===0&&overview.unreadNotifications.total>0&&<small>Unread notifications exist, but details could not be loaded yet.</small>}</>:<small>Notification information unavailable.</small>}
    </FrostedCard>
  </div>
  );
}
