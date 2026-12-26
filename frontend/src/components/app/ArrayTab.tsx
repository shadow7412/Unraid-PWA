import { useMemo } from "react";
import { Activity, HardDrive, Thermometer } from "lucide-react";
import type { ArrayAction, ArrayData } from "../../types";
import { BadgePill } from "../BadgePill";
import { FrostedCard } from "../FrostedCard";
import { ProgressBar } from "../ProgressBar";
import { SectionHeader } from "../SectionHeader";
import { UnassignedDevices } from "./UnassignedDevices";
import { PhysicalBayMap } from "./PhysicalBayMap";
import { arrayActionForState } from "../../lib/arrayAction";

type Device = ArrayData["devices"][number];
type ArrayTabProps = {
  arrayData: ArrayData;
  canWriteControls: boolean;
  activeServerId: string | null;
  serverBaseUrl: string;
  onRequestArrayAction: (action: ArrayAction) => void;
};
const realUsage=(d:Device)=>!d.isParity&&(d.usageKnown??(d.used!=="0 B"||d.free!=="0 B"))&&d.used!=="-"&&d.free!=="-";
const deviceLabel=(d:Device)=>d.name||d.id||d.device||"Unnamed disk";
function DeviceTile({device}:{device:Device}){
  const known=realUsage(device),errors=device.errorsKnown===false?"—":String(device.errors);
  const status=device.status?.replace(/^DISK_/,"").replace(/_/g," ").toLowerCase();
  return <details className="storage-device">
    <summary>
      <span className="storage-device-icon"><HardDrive size={20}/></span>
      <span className="storage-device-main"><strong>{deviceLabel(device)}</strong><small>{[device.device,device.size].filter(Boolean).join(" · ")}</small></span>
      <span className="storage-device-meta"><span><Thermometer size={13}/>{device.temp}</span><span className={device.errors>0?"storage-errors":""}><Activity size={13}/>{errors} errors</span></span>
      <span className="storage-device-usage">{known?<><span>{Math.round(device.usagePercent)}%</span><ProgressBar value={device.usagePercent}/></>:<small>{device.isParity?"Parity":"Usage unavailable"}</small>}</span>
    </summary>
    <dl className="storage-device-details">
      {status&&<><dt>Status</dt><dd>{status}</dd></>}
      {typeof device.spinning==="boolean"&&<><dt>Activity</dt><dd>{device.spinning?"Spinning":"Not spinning"}</dd></>}
      {!device.isParity&&device.filesystem!=="unknown"&&<><dt>Filesystem</dt><dd>{device.filesystem}</dd></>}
      {known&&<><dt>Used</dt><dd>{device.used}</dd><dt>Free</dt><dd>{device.free}</dd></>}
      {device.diskType==="pool"&&device.pool!=="pool"&&<><dt>Pool</dt><dd>{device.pool}</dd></>}
    </dl>
  </details>;
}
function DiskGroup({title,devices,empty}:{title:string;devices:Device[];empty:string}){
  return <FrostedCard className="storage-group">
    <SectionHeader title={title} right={<BadgePill value={devices.length}/>}/>
    <div className="storage-device-grid">{devices.map(device=><DeviceTile key={device.id||device.device} device={device}/>)}</div>
    {!devices.length&&<small>{empty}</small>}
  </FrostedCard>;
}
export function ArrayTab({arrayData,canWriteControls,onRequestArrayAction,activeServerId,serverBaseUrl}:ArrayTabProps){
  const action=arrayActionForState(arrayData.state);
  const sorted=useMemo(()=>[...arrayData.devices].sort((a,b)=>deviceLabel(a).localeCompare(deviceLabel(b),undefined,{numeric:true,sensitivity:"base"})),[arrayData.devices]);
  const parityDisks=sorted.filter(d=>d.isParity), arrayDisks=sorted.filter(d=>!d.isParity&&d.diskType==="array"), poolDisks=sorted.filter(d=>!d.isParity&&d.diskType==="pool");
  return <div className="array-page-grid compact-storage">
    {activeServerId&&<PhysicalBayMap key={JSON.stringify([activeServerId,serverBaseUrl])} serverId={activeServerId} arrayDevices={sorted}/>}
    <details className="card storage-section" open>
      <summary><strong>Array</strong><BadgePill value={parityDisks.length+arrayDisks.length}/></summary>
      <div className="storage-overview-line">
        <div className="storage-overview-capacity">
          <div className="row"><strong>{arrayData.state}</strong><small>{arrayData.capacity.used} used · {arrayData.capacity.free} free · {arrayData.capacity.total} total</small></div>
          {arrayData.capacity.total!=="-"&&<ProgressBar value={arrayData.capacity.usagePercent} showPercentage/>}
        </div>
        {action&&<div className="actions"><button disabled={!canWriteControls} onClick={()=>onRequestArrayAction(action)}>{action==="start"?"Start array":"Stop array"}</button></div>}
      </div>
      <FrostedCard className="storage-group">
        <SectionHeader title="Parity disks" right={<BadgePill value={parityDisks.length}/>}/>
        {arrayData.parity&&<div className="storage-parity-status"><span>Check: <strong>{arrayData.parity.status}</strong></span><span>Errors: <strong>{arrayData.parity.errors}</strong></span>{arrayData.parity.running&&<ProgressBar value={arrayData.parity.progress} showPercentage/>}</div>}
        <div className="storage-device-grid">{parityDisks.map(device=><DeviceTile key={device.id||device.device} device={device}/>)}</div>
        {!parityDisks.length&&<small>No parity disks detected.</small>}
      </FrostedCard>
      <DiskGroup title="Array disks" devices={arrayDisks} empty="No array disks detected."/>
    </details>
    <details className="card storage-section" open>
      <summary><strong>Cache</strong><BadgePill value={poolDisks.length}/></summary>
      <DiskGroup title="Cache / pool disks" devices={poolDisks} empty="No pool disks detected."/>
    </details>
    <details className="card storage-section" open>
      <summary><strong>Unassigned</strong></summary>
      <UnassignedDevices serverId={activeServerId}/>
    </details>
  </div>;
}
