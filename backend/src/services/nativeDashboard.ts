import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { NativeDashboard, DiskLocationGroup, UnassignedDevices, PhysicalDiskInventory } from "../types/api.js";

const obj = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown): string => typeof value === "string" && value.trim() ? value.trim() : "";
const num = (value: unknown): number | null => {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const n = Number(value); return Number.isFinite(n) ? n : null;
};
const positive = (value: unknown): number | null => {const n=num(value); return n!==null&&n>0?n:null;};
const pct = (value: unknown): number | null => {const n=num(value);return n===null?null:Math.round(Math.max(0,Math.min(100,n)));};
const devicePath = (value: unknown): string => {const raw=text(value),s=raw.startsWith("/dev/")?raw:raw?"/dev/"+raw:"";return /^\/dev\/(?:sd[a-z]+|hd[a-z]+|nvme\d+n\d+|vd[a-z]+)$/.test(s)?s:"";};
const bytes = (n: unknown): string => {
  const v = positive(n); if(v===null)return "";
  let amount=v, i=0; const units=["B","KB","MB","GB","TB","PB"];
  while(amount>=1024&&i<units.length-1){amount/=1024;i++;}
  return `${amount.toFixed(amount>=100?0:1)} ${units[i]}`;
};

/** Accept only actual raster case artwork returned by the native API. Never
 * fetch arbitrary external URLs or expose a native server credential. */
function caseImage(value: unknown): string | null {
  const candidate = text(value).replace(/^data:image\/(?:png|jpeg|webp);base64,/i,"");
  if (!candidate || !/^[A-Za-z0-9+/]+={0,2}$/.test(candidate)) return null;
  const b=Buffer.from(candidate,"base64");
  if(b.length<12)return null;
  let mime="";
  if(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))mime="png";
  else if(b[0]===255&&b[1]===216&&b[2]===255)mime="jpeg";
  else if(b.subarray(0,4).toString()==="RIFF"&&b.subarray(8,12).toString()==="WEBP")mime="webp";
  return mime?`data:image/${mime};base64,${candidate}`:null;
}

export function mapNativeDashboard(core: unknown, extras: unknown, locations: DiskLocationGroup[] | null): NativeDashboard {
  const c=obj(core), x=obj(extras), info=obj(x.info), hardware=obj(info.system), board=obj(info.baseboard), cpu=obj(info.cpu), os=obj(info.os), packs=obj(cpu.packages);
  const primary=text(obj(info.primaryNetwork).name);
  const ifaceValue=info.networkInterfaces;
  const compatible=obj(info.devices).network;
  const linkSpeed=(value:unknown):number|null=>{
    const direct=positive(value);if(direct!==null)return direct;
    const match=typeof value==="string"?/^([0-9]+(?:\.[0-9]+)?)\s*(Mbps|Mb\/s|Gbps|Gb\/s)$/i.exec(value.trim()):null;
    return match&&Number(match[1])>0?Number(match[1])*(match[2].toLowerCase().startsWith("g")?1000:1):null;
  };
  const source=Array.isArray(ifaceValue)?ifaceValue:Array.isArray(compatible)?compatible:null;
  const interfaces=source===null?null:source.map(obj).flatMap(row=>{
    const name=text(row.name)||text(row.iface);
    if(!name||row.internal===true||name==="lo")return [];
    const isPrimary=primary?name===primary:false;
    // Show physical links and meaningful host bonds/primary bridge only,
    // never individual Docker bridges/veths. Unknown link traits stay unknown.
    const bond=/^bond[0-9]+$/.test(name);
    const physicalName=/^(?:eth[0-9]+|en[a-z0-9]+)$/.test(name);
    if(!isPrimary&&!bond&&row.virtual!==false&&!(row.virtual==null&&physicalName))return [];
    if(!isPrimary&&!bond&&/^(?:docker|veth|br-|virbr)/.test(name))return [];
    return [{name,description:text(row.description)||[text(row.vendor),text(row.model)].filter(Boolean).join(" "),
      speedMbps:linkSpeed(row.speed),mtu:positive(row.mtu),duplex:text(row.duplex),state:text(row.operstate)||text(row.status),
      virtual:typeof row.virtual==="boolean"?row.virtual:null,primary:primary?isPrimary:null,
      ipv4:array(row.ipv4Addresses).map(a=>text(obj(a).address)).filter(Boolean)}];
  }).sort((a,b)=>Number(b.primary)-Number(a.primary)||Number(a.virtual)-Number(b.virtual)||a.name.localeCompare(b.name,undefined,{numeric:true}));
  const gpuValue=obj(info.devices).gpu;
  const gpu=Array.isArray(gpuValue)?array(gpuValue).map(obj).map(row=>({
    id:text(row.id), vendor:text(row.vendorname), type:text(row.type), product:text(row.productid),
  })):null;
  const coreLoads=array(obj(obj(c.metrics).cpu).cpus).map(row=>pct(obj(row).percentTotal));
  const temps=array(packs.temp).map(positive).filter((n):n is number=>n!==null);
  return {
    caseImage:caseImage(obj(obj(info.display).case).base64),
    system:{manufacturer:text(hardware.manufacturer),model:text(hardware.model),version:text(hardware.version),architecture:text(os.arch),uefi:typeof os.uefi==="boolean"?os.uefi:null},
    board:{version:text(board.version),memorySlots:positive(board.memSlots),maximumMemory:bytes(board.memMax)},
    cpu:{socket:text(cpu.socket),minGhz:positive(cpu.speedmin),maxGhz:positive(cpu.speedmax),logicalLoads:coreLoads,
      packagePowerW:positive(packs.totalPower),packageTempC:temps.length?Math.max(...temps):null},
    interfaces,gpu,apiIdentity:text(obj(x.me).name),diskLocations:locations,
  };
}

export function mapDiskLocations(locationValue:unknown,groupValue:unknown,deviceValue:unknown):DiskLocationGroup[]|null {
  if (!locationValue||!groupValue||!deviceValue||Array.isArray(locationValue)||Array.isArray(groupValue)||Array.isArray(deviceValue))return null;
  const locations=obj(locationValue), groups=obj(groupValue), devices=obj(deviceValue);
  return Object.entries(groups).flatMap(([gid,groupValue])=>{
    const group=obj(groupValue), name=text(group.group_name);if(!name)return [];
    const trays=Object.entries(locations).flatMap(([deviceId,value])=>{
      const row=obj(value);if(String(row.groupid)!==gid)return [];
      const tray=num(row.tray);if(tray===null||!Number.isInteger(tray)||tray<0)return [];
      const dev=obj(devices[deviceId]);
      return [{tray,device:text(dev.devicenode)||text(dev.device),model:text(dev.model_name),status:text(dev.status)}];
    }).sort((a,b)=>a.tray-b.tray);
    return [{id:gid,name,columns:positive(group.grid_columns),rows:positive(group.grid_rows),trays}];
  });
}

export async function readDiskLocation(serverId:string,env:NodeJS.ProcessEnv=process.env):Promise<DiskLocationGroup[]|null>{
  const dir=env.UNRAID_BFF_DISK_LOCATION_DIR?.trim();
  if(!dir||env.UNRAID_BFF_NATIVE_METADATA_SERVER_ID!==serverId)return null;
  try{const [l,g,d]=await Promise.all(["locations.json","groups.json","devices.json"].map(file=>readFile(join(dir,file),"utf8").then(JSON.parse)));
    return mapDiskLocations(l,g,d);
  }catch{return null;}
}

type DiscoveredDisk={path:string;model:string};
/** The UD runtime INI enumerates by-id devices and partitions. Only whole
 * physical disks qualify; don't expose serials, udev properties or paths from
 * unrelated sections. This file does not report mounted filesystem usage. */
export function parseUnassignedIni(value:string):DiscoveredDisk[]|null{
  let current:Record<string,string>|null=null, seen=false;
  const sections:Record<string,string>[]=[];
  for(const line of value.split(/\r?\n/)){
    if(/^\s*\[[^\]]+\]\s*$/.test(line)){current={};sections.push(current);seen=true;continue;}
    if(!current)continue;
    const m=/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i.exec(line);
    if(m)current[m[1].toUpperCase()]=m[2].replace(/^"(.*)"$/,"$1");
  }
  if(!seen&&value.trim())return null;
  const paths=new Map<string,DiscoveredDisk>();
  for(const row of sections){
    if(row.DEVTYPE!=="disk")continue;
    const path=devicePath(row.DEVNAME);
    if(path)paths.set(path,{path,model:(row.ID_MODEL??"").replaceAll("_"," ")});
  }
  return [...paths.values()];
}

export async function readUnassignedDevices(serverId:string,env:NodeJS.ProcessEnv=process.env):Promise<DiscoveredDisk[]|null>{
  const file=env.UNRAID_BFF_UNASSIGNED_DEVICES_FILE?.trim();
  if(!file||env.UNRAID_BFF_NATIVE_METADATA_SERVER_ID!==serverId)return null;
  try{return parseUnassignedIni(await readFile(file,"utf8"));}catch{return null;}
}

export function mapUnassigned(serverId:string,data:unknown,plugin:DiscoveredDisk[]|null):UnassignedDevices{
  const result=obj(data), source=plugin!==null?result.disks:result.assignableDisks;
  const found=Array.isArray(source)?source.map(obj):null;
  if(!found&&plugin===null)return {serverId,source:"unavailable",devices:[]};
  const native=new Map((found??[]).flatMap(row=>{const path=devicePath(row.device);return path?[[path,row] as const]:[];}));
  const candidates=plugin??[...native].map(([path,row])=>({path,model:text(row.name)}));
  return{serverId,source:plugin!==null?"plugin":"api",devices:candidates.map(d=>{
    const row=native.get(d.path)??{};
    return{path:d.path,model:text(row.name)||d.model,vendor:text(row.vendor),size:bytes(row.size),interfaceType:text(row.interfaceType),health:text(row.smartStatus)};
  })};
}


// Serial identity must be explicitly supplied by native physical inventory:
// never derive it from a logical array ID, bay number or kernel device path.
export function mapPhysicalInventory(serverId:string,data:unknown):PhysicalDiskInventory{
  const raw=obj(data).disks;
  if(!Array.isArray(raw))throw Error("Physical disk inventory unavailable.");
  const candidates=raw.map(obj).flatMap(row=>{
    const serial=text(row.serialNum).trim(),path=devicePath(row.device);
    if(!serial||!path)return [];
    return [{serial,path,model:text(row.name),health:text(row.smartStatus),
      temperature:typeof row.temperature==="number"&&Number.isFinite(row.temperature)?row.temperature:null,size:bytes(row.size)}];
  });
  const devices=candidates.filter(d=>candidates.filter(x=>x.serial===d.serial).length===1&&candidates.filter(x=>x.path===d.path).length===1);
  return {serverId,updatedAt:Date.now(),devices};
}
