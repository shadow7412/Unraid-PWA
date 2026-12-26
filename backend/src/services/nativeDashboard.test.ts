import test from "node:test";
import assert from "node:assert/strict";
import { mapNativeDashboard,mapDiskLocations,parseUnassignedIni,mapUnassigned,readDiskLocation,readUnassignedDevices,mapPhysicalInventory } from "./nativeDashboard.js";
test("native telemetry preserves absent versus zero and filters interfaces",()=>{
 const d=mapNativeDashboard({metrics:{cpu:{cpus:[{percentTotal:0},{percentTotal:113},{percentTotal:null}]}}},{info:{system:{manufacturer:"Demo"},cpu:{packages:{totalPower:56,temp:[39,45,null]}},primaryNetwork:{name:"eth0"},networkInterfaces:[{name:"lo",internal:true},{name:"br0",virtual:true},{name:"eth0",speed:1000}],devices:{gpu:[]},display:{case:{base64:"PHN2Zz48L3N2Zz4="}}},me:{name:"demo"}},null);
 assert.deepEqual(d.cpu.logicalLoads,[0,100,null]);assert.equal(d.cpu.packageTempC,45);assert.equal(d.cpu.packagePowerW,56);
 assert.deepEqual(d.interfaces?.map(x=>x.name),["eth0"]);assert.equal(d.interfaces?.[0].primary,true);
 assert.equal(d.caseImage,null);assert.deepEqual(d.gpu,[]);assert.equal(d.apiIdentity,"demo");
 assert.equal(mapNativeDashboard({},null,null).gpu,null);
});
test("plugin location mapping reports assigned trays without serial metadata",()=>{
 const d=mapDiskLocations({token:{groupid:"g",tray:"2"}},{g:{group_name:"Bays",grid_columns:"2",grid_rows:"3"}},{token:{device:"sda",model_name:"Demo",status:"online",serial_number:"private"}});
 assert.deepEqual(d,[{id:"g",name:"Bays",columns:2,rows:3,trays:[{tray:2,device:"sda",model:"Demo",status:"online"}]}]);
});
test("unassigned plugin whole disks only, unmatched native telemetry stays unknown",()=>{
 const parsed=parseUnassignedIni('[by-id-A]\nDEVTYPE="disk"\nDEVNAME="/dev/sda"\nID_MODEL="Demo_Disk"\n[partition]\nDEVTYPE="partition"\nDEVNAME="/dev/sda1"\n[duplicate]\nDEVTYPE="disk"\nDEVNAME="/dev/sda"\nID_MODEL="Demo_Disk"\n');
 assert.deepEqual(parsed,[{path:"/dev/sda",model:"Demo Disk"}]);
 assert.equal(parseUnassignedIni("not ini"),null);
 const r=mapUnassigned("s",{disks:[{device:"sda",name:"Disk A",size:1024,smartStatus:"PASSED"}]},parsed);
 assert.deepEqual(r,{serverId:"s",source:"plugin",devices:[{path:"/dev/sda",model:"Disk A",vendor:"",size:"1.0 KB",interfaceType:"",health:"PASSED"}]});
 assert.equal(mapUnassigned("s",{},null).source,"unavailable");assert.equal(mapUnassigned("s",{assignableDisks:[]},null).source,"api");
});
test("plugin file reads only configured server",async()=>{
 const env={UNRAID_BFF_NATIVE_METADATA_SERVER_ID:"other",UNRAID_BFF_DISK_LOCATION_DIR:"/not-real",UNRAID_BFF_UNASSIGNED_DEVICES_FILE:"/not-real"};
 assert.equal(await readDiskLocation("s",env),null);assert.equal(await readUnassignedDevices("s",env),null);
});


test("physical inventory preserves only unique explicit serial and path identities",()=>{
 const result=mapPhysicalInventory("fixture",{disks:[
  {serialNum:"SERIAL-A",device:"/dev/sda",name:"Fixture",size:1024,temperature:34,smartStatus:"PASSED"},
  {serialNum:"SERIAL-B",device:"/dev/sdb",name:"Other",temperature:null},
  {serialNum:"DUP",device:"/dev/sdc"},{serialNum:"DUP",device:"/dev/sdd"},
  {serialNum:"OTHER",device:"/dev/sdb"},{device:"/dev/sde"},
 ]});
 assert.equal(result.serverId,"fixture");
 assert.deepEqual(result.devices.map(d=>[d.serial,d.path,d.temperature]),[["SERIAL-A","/dev/sda",34]]);
 assert.throws(()=>mapPhysicalInventory("fixture",{}));
});


test("native interface inventory maps real known fields only; hides Docker virtual interfaces",()=>{
 const d=mapNativeDashboard({}, {info:{devices:{network:[
  {iface:"eth0",model:"Fixture NIC",vendor:"Example",virtual:false,speed:"1 Gbps"},
  {iface:"bond0",virtual:true,speed:"2000"},
  {iface:"docker0",virtual:true,speed:"10000"},
  {iface:"veth123",virtual:true},{iface:"br-123",virtual:true},
  {iface:"eth1",virtual:false,speed:"unknown"},
 ],gpu:[]}}},null);
 assert.deepEqual(d.interfaces?.map(x=>x.name),["eth0","eth1","bond0"]);
 const eth=d.interfaces?.[0];assert.equal(eth?.speedMbps,1000);assert.equal(eth?.mtu,null);assert.equal(eth?.primary,null);assert.equal(eth?.state,"");assert.deepEqual(eth?.ipv4,[]);
 assert.equal(d.interfaces?.[1].speedMbps,null);assert.deepEqual(d.gpu,[]);
 assert.deepEqual(mapNativeDashboard({}, {info:{devices:{network:[]}}},null).interfaces,[]);
});
