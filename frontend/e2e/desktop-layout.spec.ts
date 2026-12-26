import { expect, test } from "@playwright/test";
import {dashboardSnapshot} from "./overview-fixture";

const config = {configured:true,id:"fixture",name:"Demo server",baseUrl:"http://example.invalid",scopes:["docker:update_any"],canWrite:true};
const overview = {
  cpuPercent:37, cpuModel:"Example 12-core CPU",cpuCores:12,cpuThreads:24,cpuSpeedGhz:3.62,
  memoryPercent:48,memoryUsed:"30 GB",memoryTotal:"64 GB",memoryAvailable:"34 GB",memoryCache:"19 GB",memoryFree:"15 GB",
  hostname:"fixture-host",uptime:"14 days",motherboard:"Example motherboard",osDistro:"Unraid",licenseType:"Pro",unraidVersion:"7.4.1",kernelVersion:"6.12.0",
  arrayState:"STARTED",arrayUsagePercent:63,arrayUsed:"36 TB",arrayFree:"21 TB",arrayTotal:"57 TB",
  parity:{status:"completed",progress:100,errors:0,running:false},lastParityCheck:{date:"2026-12-20",duration:"8 hours",speed:"145 MB/s"},
  ups:{devices:[{id:"ups",name:"Example UPS",model:"Example UPS",status:"online",batteryLevel:100,estimatedRuntimeSeconds:900,batteryHealth:"good",inputVoltage:240,outputVoltage:240,loadPercentage:34}]},
  unreadNotifications:{total:1,alert:0,warning:1,info:0},notifications:[{id:"example",type:"warning",title:"Example notification",category:"System",date:"2026-12-20",snippet:"Review the scheduled check."}],
  dashboard:{caseImage:null,system:{manufacturer:"Example",model:"Server 100",version:"1",architecture:"x86_64",uefi:true},board:{version:"1.2",memorySlots:4,maximumMemory:"128 GB"},cpu:{socket:"AM4",minGhz:1.8,maxGhz:4.5,logicalLoads:[22,35,70,18,10,91,27,19],packagePowerW:62,packageTempC:51},interfaces:[{name:"eth0",description:"",speedMbps:1000,mtu:1500,duplex:"full",state:"up",virtual:false,primary:true,ipv4:["192.0.2.1"]},{name:"br0",description:"",speedMbps:null,mtu:1500,duplex:"",state:"up",virtual:true,primary:false,ipv4:[]}],gpu:[{id:"fixture",type:"Display",vendor:"Example",product:"GPU 100"}],apiIdentity:"Fixture API",diskLocations:[{id:"a",name:"Main bays",columns:3,rows:1,trays:[{tray:1,device:"sda",model:"Example HDD",status:"online"},{tray:2,device:"sdb",model:"Example HDD",status:"online"}]}]},
  accessUrls:[{type:"LAN",name:"Example",ipv4:"http://example.invalid",ipv6:"-"}],
};
const containers = [
 { id:"alpha",name:"A very long descriptive container name",image:"example/very-long-repository-name@sha256:"+"a".repeat(64),stateLabel:"RUNNING",status:"running",autoStart:true,iconUrl:"",network:"bridge",endpoint:"-",ports:"-",createdAt:"-" },
 { id:"beta",name:"Background service",image:"example/background",stateLabel:"EXITED",status:"stopped",autoStart:false,iconUrl:"",network:"bridge",endpoint:"-",ports:"-",createdAt:"-" },
];
async function mock(page: import("@playwright/test").Page) {
  const responses: Record<string,unknown> = {
    "/api/servers/status":config, "/api/servers":{activeServerId:"fixture",servers:[config]},
    "/api/settings/app":{themeMode:"dark",accentColor:"orange"}, "/api/overview":dashboardSnapshot(overview),
    "/api/docker":{serverId:"fixture",summary:{running:1,stopped:1},organizerSource:"legacy",organizer:[{type:"folder",id:"legacy:media",name:"Service group",children:[{type:"container",containerId:"alpha"}]},{type:"container",containerId:"beta"}],containers},
    "/api/array/bays":{serverId:"fixture",revision:null,layout:{columns:1,bays:[]}}, "/api/array/bays/access":{canEdit:true}, "/api/shares":{shares:[]}, "/api/array":{state:"STARTED",capacity:{used:"36 TB",free:"21 TB",total:"57 TB",usagePercent:63},parity:{status:"completed",errors:0,progress:100,running:false},devices:[{id:"parity",device:"sdb",role:"parity",diskType:"array",isParity:true,pool:"parity",filesystem:"unknown",temp:"37 °C",size:"8 TB",used:"0 B",free:"0 B",errors:0,usagePercent:0},{id:"disk1",device:"sda",usageKnown:true,role:"array",diskType:"array",isParity:false,pool:"array",filesystem:"xfs",temp:"39 °C",size:"8 TB",used:"5 TB",free:"3 TB",errors:0,usagePercent:63},{id:"cache",device:"nvme0n1",role:"pool",diskType:"pool",isParity:false,pool:"cache",filesystem:"btrfs",temp:"40 °C",size:"1 TB",used:"400 GB",free:"600 GB",errors:0,usagePercent:40}]},"/api/array/unassigned":{serverId:"fixture",source:"plugin",devices:[{path:"/dev/sdz",model:"Unassigned fixture",vendor:"Example",size:"2 TB",interfaceType:"USB",health:"PASSED"}]}, "/api/vms":{vms:[]},
  };
  await page.route("**/api/**", route => route.fulfill({json:responses[new URL(route.request().url()).pathname] ?? {}}));
  await page.goto("/");
  await expect(page.getByRole("heading",{name:"Processor",exact:true})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Server",exact:true})).toBeVisible();
  // Let the shared entrance animation settle before measuring layout.
  await page.locator(".overview-grid").evaluate(async el => {
    await Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished.catch(()=>{})));
  });
}
async function centeredCog(page: import("@playwright/test").Page) {
  const offsets = await page.getByRole("button",{name:"Settings",exact:true}).evaluate(el=>{
    const b=el.getBoundingClientRect(),s=el.querySelector("svg")!.getBoundingClientRect();
    return [Math.abs(b.x+b.width/2-s.x-s.width/2),Math.abs(b.y+b.height/2-s.y-s.height/2),b.width-b.height];
  });
  expect(offsets[0]).toBeLessThan(1);
  expect(offsets[1]).toBeLessThan(1);
  expect(Math.abs(offsets[2])).toBeLessThan(1);
}

async function columnGeometry(page:import("@playwright/test").Page) {
  return page.locator(".native-dashboard > .dashboard-column").evaluateAll(columns=>columns.map(column=>
    Array.from(column.querySelectorAll(":scope > .card")).map(card=>{
      const box=card.getBoundingClientRect();
      return {title:card.querySelector("h2")?.textContent??"",x:box.x+window.scrollX,y:box.y+window.scrollY,width:box.width,height:box.height,bottom:box.bottom+window.scrollY,right:box.right+window.scrollX};
    })));
}
type CardGeometry=Awaited<ReturnType<typeof columnGeometry>>[number][number];
function assertCompactColumns(columns:CardGeometry[][]){
  for(const column of columns){
    for(let i=1;i<column.length;i++){
      expect(Math.abs(column[i].x-column[0].x)).toBeLessThan(.2);
      // The configured .65rem gap is independent of adjacent card heights.
      expect(column[i].y-column[i-1].bottom).toBeCloseTo(10.4,0);
    }
  }
}
async function assertProcessorExpansion(page:import("@playwright/test").Page){
  const base=await columnGeometry(page);
  const summary=page.getByText("Logical CPUs (8)",{exact:true});
  await summary.click();
  await expect(page.getByText("CPU 0 · 22%")).toBeVisible();
  const expanded=await columnGeometry(page);
  const columnIndex=base.findIndex(column=>column.some(card=>card.title==="Processor"));
  const processorIndex=base[columnIndex].findIndex(card=>card.title==="Processor");
  const delta=expanded[columnIndex][processorIndex].height-base[columnIndex][processorIndex].height;
  expect(delta).toBeGreaterThan(0);
  expect(expanded.map(column=>column.map(card=>card.title))).toEqual(base.map(column=>column.map(card=>card.title)));
  for(let col=0;col<base.length;col++){
    for(let index=0;index<base[col].length;index++){
      const before=base[col][index], after=expanded[col][index];
      const following=col===columnIndex&&index>processorIndex;
      expect(Math.abs(after.x-before.x)).toBeLessThan(.2);
      expect(Math.abs(after.y-before.y-(following?delta:0))).toBeLessThan(.2);
      expect(Math.abs(after.width-before.width)).toBeLessThan(.2);
      if(col!==columnIndex||index!==processorIndex)expect(Math.abs(after.height-before.height)).toBeLessThan(.2);
    }
  }
  assertCompactColumns(expanded);
  await summary.click();
  await expect(page.getByText("CPU 0 · 22%")).not.toBeVisible();
  const collapsed=await columnGeometry(page);
  for(let col=0;col<base.length;col++)for(let index=0;index<base[col].length;index++){
    expect(Math.abs(collapsed[col][index].y-base[col][index].y)).toBeLessThan(.2);
    expect(Math.abs(collapsed[col][index].height-base[col][index].height)).toBeLessThan(.2);
  }
}

test("desktop dashboard uses available columns, top navigation, 5px cards and centered settings",async ({page})=>{
  await page.setViewportSize({width:1440,height:950});
  await mock(page);
  await expect(page.getByText("37%",{exact:true})).toBeVisible();
  const columns=await columnGeometry(page);
  expect(columns.map(column=>column.map(card=>card.title))).toEqual([
    ["Server","System","Power","Users"],
    ["Motherboard","Parity","Disk Location","Docker & VMs"],
    ["Processor","Interface","GPU","Notifications"],
  ]);
  assertCompactColumns(columns);
  expect(Math.abs(columns[0][0].y-columns[1][0].y)).toBeLessThan(2);
  expect(Math.abs(columns[1][0].y-columns[2][0].y)).toBeLessThan(2);
  expect(columns[2][0].right-columns[0][0].x).toBeGreaterThan(1300);
  expect(await page.locator(".dashboard-column > .card").first().evaluate(el=>getComputedStyle(el).borderRadius)).toBe("5px");
  const nav=await page.locator(".tabbar").boundingBox();
  expect(nav!.y+nav!.height).toBeLessThanOrEqual(columns[0][0].y);
  await assertProcessorExpansion(page);
  await centeredCog(page);
  if(process.env.DESKTOP_FIXTURE_SCREENSHOT) await page.screenshot({path:process.env.DESKTOP_FIXTURE_SCREENSHOT,fullPage:true});
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Service group 1/1 running",exact:true}).click();
  const card=page.locator(".docker-container-card").first();
  await expect(card).toContainText("A very long descriptive container name");
  await card.evaluate(async el=>{await Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished.catch(()=>{})));});
  const name=await card.locator(".docker-title").boundingBox(), image=await card.locator(".docker-image").boundingBox(), actions=await card.locator(".docker-card-actions").boundingBox();
  expect(name!.x).toBeLessThan(image!.x);
  expect(image!.x).toBeLessThan(actions!.x);
  expect(Math.abs(name!.y+name!.height/2-(actions!.y+actions!.height/2))).toBeLessThan(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
});

test("phone retains single column, bottom navigation and centered settings",async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mock(page);
  await expect(page.getByText("37%",{exact:true})).toBeVisible();
  const columns=await columnGeometry(page);
  expect(columns.map(column=>column.map(card=>card.title))).toEqual([[
    "Server","Motherboard","Processor","System","Parity","Interface","Power","Disk Location","GPU","Users","Docker & VMs","Notifications",
  ]]);
  assertCompactColumns(columns);
  await assertProcessorExpansion(page);
  await page.evaluate(()=>window.scrollTo(0,0));
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
  const nav=await page.locator(".tabbar").boundingBox();
  expect(nav!.y).toBeGreaterThan(700);
  await centeredCog(page);
});

test("native telemetry cards, collapsed cores and ordered lazy storage inventory",async ({page})=>{
  await page.setViewportSize({width:1400,height:900});
  const calls:string[]=[];
  page.on("request", req=>{if(req.url().includes("/api/array/unassigned")) calls.push(req.headers()["x-unraid-server-id"]);});
  await mock(page);
  for(const heading of ["Motherboard","System","Parity","Interface","Power","Disk Location","GPU","Users"]) await expect(page.getByRole("heading",{name:heading,exact:true})).toBeVisible();
  await expect(page.getByText("CPU 0 · 22%")).not.toBeVisible();
  await page.getByText("Logical CPUs (8)",{exact:true}).click();
  await expect(page.getByText("CPU 0 · 22%")).toBeVisible();
  expect(calls).toEqual([]);
  await page.getByRole("button",{name:"Storage",exact:true}).click();
  const sections=page.locator("details.storage-section");
  await expect(sections).toHaveCount(3);
  expect(await sections.locator(":scope > summary strong").allTextContents()).toEqual(["Array","Cache","Unassigned"]);
  expect(await sections.evaluateAll(items=>items.every(x=>(x as HTMLDetailsElement).open))).toBeTruthy();
  await expect(sections.first().getByRole("heading").first()).toHaveText("Parity disks");
  await expect(page.getByText("Unassigned fixture",{exact:true})).toBeVisible();
  expect(calls.length).toBeGreaterThan(0);
  expect([...new Set(calls)]).toEqual(["fixture"]);
});

test("storage tiles are compact and physical bays opt in to serial inventory",async ({page})=>{
  await page.setViewportSize({width:1440,height:950});
  let calls=0, variant=0, owner=true;
  let shared:{serverId:string;revision:string|null;layout:{columns:number;bays:Array<{id:string;label:string;serial:string}>}}={serverId:"fixture",revision:null,layout:{columns:1,bays:[]}};
  await mock(page);
  await page.context().addCookies([{name:"unpwa_csrf",value:"fixture",url:page.url()}]);
  await page.route("**/api/array/bays/access",route=>route.fulfill({json:{canEdit:owner}}));
  await page.route("**/api/array/bays",route=>{
    if(route.request().method()!=="PUT")return route.fulfill({json:shared});
    expect(route.request().headers()["x-csrf-token"]).toEqual("fixture");
    const input=route.request().postDataJSON();
    if(!owner)return route.fulfill({status:403,json:{error:"Owner authorization required."}});
    if(input.revision!==shared.revision)return route.fulfill({status:409,json:{error:"Another device changed the saved bay layout. Review it before saving again."}});
    shared={serverId:"fixture",revision:crypto.randomUUID(),layout:input.layout};
    return route.fulfill({json:shared});
  });
  await page.route("**/api/array/physical",route=>{
    calls++;
    if(variant===2)return route.fulfill({status:502,json:{error:"unavailable"}});
    return route.fulfill({json:{serverId:"fixture",updatedAt:Date.now(),devices:variant===1?[
      {serial:"SERIAL-A",path:"/dev/sdc",model:"Fixture A",health:"PASSED",temperature:34,size:"8 TB"},
      {serial:"SERIAL-C",path:"/dev/sda",model:"Replacement",health:"PASSED",temperature:35,size:"8 TB"},
    ]:[
      {serial:"SERIAL-A",path:"/dev/sda",model:"Fixture A",health:"PASSED",temperature:34,size:"8 TB"},
      {serial:"SERIAL-B",path:"/dev/sdb",model:"Fixture B",health:"PASSED",temperature:37,size:"4 TB"},
    ]}});
  });
  await page.getByRole("button",{name:"Storage",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Array disks",exact:true})).toBeVisible();
  expect(calls).toBe(0);
  const parity=page.getByRole("heading",{name:"Parity disks",exact:true});
  const array=page.getByRole("heading",{name:"Array disks",exact:true});
  expect((await array.boundingBox())!.y-(await parity.boundingBox())!.y).toBeLessThan(180);
  await page.getByRole("button",{name:"Configure bays"}).click();
  await expect(page.getByRole("dialog",{name:"Edit physical bays"})).toBeVisible();
  await expect.poll(()=>calls).toBe(1);
  await page.getByLabel("Rows",{exact:true}).fill("1");
  await page.getByLabel("Columns",{exact:true}).fill("2");
  await page.getByRole("button",{name:"Apply grid"}).click();
  await expect(page.getByRole("button",{name:"Add bay"})).toHaveCount(0);
  await expect(page.getByLabel("Bay 1 label")).toHaveCount(0);
  await page.getByLabel("Bay 1 disk serial").selectOption("SERIAL-A");
  await expect(page.getByLabel("Bay 2 disk serial").locator('option[value="SERIAL-A"]')).toHaveCount(0);
  await page.getByLabel("Bay 2 disk serial").selectOption("SERIAL-B");
  await page.getByRole("button",{name:"Save layout"}).click();
  const bays=page.locator(".bay-map-scroll .physical-bay");
  await expect(bays).toHaveCount(2);
  await expect(bays.first()).toContainText("Fixture A");
  await expect(bays.first()).toContainText("disk1 · array");
  await expect(bays.last()).toContainText("Fixture B");
  expect((await bays.first().boundingBox())!.y).toBeCloseTo((await bays.last().boundingBox())!.y,0);
  if(process.env.STORAGE_DESKTOP_SCREENSHOT)await page.screenshot({path:process.env.STORAGE_DESKTOP_SCREENSHOT,fullPage:true});
  variant=1;
  await page.getByRole("button",{name:"Refresh physical inventory"}).click();
  await expect(bays.first()).toContainText("Fixture A"); // kernel renumbering does not change bay assignment
  await expect(bays.last()).toContainText("Not detected");
  await expect(page.locator(".bay-unmapped")).toContainText("Replacement");
  variant=2;
  await page.getByRole("button",{name:"Refresh physical inventory"}).click();
  await expect(page.locator(".bay-age")).toHaveAttribute("data-state","unavailable");
  await expect(bays.first()).toContainText("Fixture A");
  await expect(bays.last()).toContainText("Not detected");
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
  if(process.env.STORAGE_MOBILE_SCREENSHOT)await page.screenshot({path:process.env.STORAGE_MOBILE_SCREENSHOT,fullPage:true});
  variant=0;
  await page.getByRole("button",{name:"Dash",exact:true}).click();
  await page.getByRole("button",{name:"Storage",exact:true}).click();
  await expect(bays.first()).toContainText("Fixture A");
  await expect(bays.last()).toContainText("Fixture B"); // shared mapping remained
  expect(shared.layout.bays.length).toBe(2);
  await page.getByRole("button",{name:"Edit physical bays"}).click();
  await page.getByLabel("Rows",{exact:true}).fill("2");
  await page.getByRole("button",{name:"Apply grid"}).click();
  await expect(page.getByLabel("Bay 1 disk serial")).toHaveValue("SERIAL-A");
  await expect(page.getByLabel("Bay 2 disk serial")).toHaveValue("SERIAL-B");
  await expect(page.getByLabel("Bay 4 disk serial")).toHaveValue("");
  await page.getByLabel("Rows",{exact:true}).fill("1");
  await page.getByLabel("Columns",{exact:true}).fill("1");
  await page.getByRole("button",{name:"Apply grid"}).click();
  await expect(page.getByText("1 removed assignment will be unmapped on save.")).toBeVisible();
  expect(shared.layout.bays.length).toBe(2);
  await page.getByRole("button",{name:"Cancel",exact:true}).click();
  await page.getByRole("button",{name:"Edit physical bays"}).click();
  await page.getByLabel("Bay 1 disk serial").selectOption("");
  shared={...shared,revision:crypto.randomUUID(),layout:{...shared.layout,bays:shared.layout.bays.map((b,i)=>i===0?{...b,serial:"SERIAL-C"}:b)}};
  await page.getByRole("button",{name:"Save layout"}).click();
  await expect(page.getByRole("button",{name:"Discard draft and load saved layout"})).toBeVisible();
  await expect(page.getByLabel("Bay 1 disk serial")).toHaveValue("");
  await expect(bays.first()).toContainText("SERIAL-C");
  await expect(page.getByRole("button",{name:"Save layout"})).toBeDisabled();
  await page.getByRole("button",{name:"Discard draft and load saved layout"}).click();
  await expect(page.getByLabel("Bay 1 disk serial")).toHaveValue("SERIAL-C");
  await page.getByRole("button",{name:"Cancel",exact:true}).click();
  // New browser context with no previous client storage sees the same maps.
  const other=await page.context().browser()!.newContext();
  try{
    const guest=await other.newPage();
    await mock(guest);
    await guest.route("**/api/array/bays/access",route=>route.fulfill({json:{canEdit:false}}));
    await guest.route("**/api/array/bays",route=>route.fulfill({json:shared}));
    await guest.route("**/api/array/physical",route=>route.fulfill({json:{serverId:"fixture",updatedAt:Date.now(),devices:[]}}));
    await guest.getByRole("button",{name:"Storage",exact:true}).click();
    await expect(guest.locator(".bay-map-scroll .physical-bay").first()).toContainText("SERIAL-C");
    await expect(guest.getByRole("button",{name:"Edit physical bays"})).toBeDisabled();
    await expect(guest.getByText("Owner access required to edit bays.")).toBeVisible();
  }finally{await other.close();}
});

test("Storage exposes only the applicable array action, with explicit safe confirmation",async ({page})=>{
  await page.addInitScript(()=>localStorage.setItem("unraid-pwa-update-interval-ms","2000"));
  await mock(page);
  await page.context().addCookies([{name:"unpwa_csrf",value:"fixture",url:page.url()}]);
  let state="STOPPED";
  const actions:string[]=[];
  await page.route("**/api/array",route=>route.fulfill({json:{state,capacity:{used:"1 TB",free:"2 TB",total:"3 TB",usagePercent:33},parity:{status:"COMPLETED",progress:100,errors:0,running:false},devices:[]}}));
  await page.route(/\/api\/array\/(start|stop)$/,route=>{
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers()["x-unraid-server-id"]).toBe("fixture");
    expect(route.request().headers()["x-csrf-token"]).toBe("fixture");
    const action=new URL(route.request().url()).pathname.split("/").at(-1)!;
    actions.push(action);
    state=action==="start"?"STARTED":"STOPPED";
    return route.fulfill({json:{ok:true}});
  });
  await page.getByRole("button",{name:"Storage",exact:true}).click();
  const start=page.getByRole("button",{name:"Start array",exact:true}),stop=page.getByRole("button",{name:"Stop array",exact:true});
  await expect(start).toBeEnabled();await expect(stop).toHaveCount(0);
  await start.click();
  const dialog=page.getByRole("dialog").filter({hasText:"Start array?"});
  await expect(dialog).toBeVisible();await expect(dialog.getByRole("button",{name:"Cancel"})).toBeFocused();
  expect(actions).toEqual([]);
  await page.keyboard.press("Enter");await expect(dialog).toHaveCount(0);expect(actions).toEqual([]);
  await start.click();
  await dialog.getByRole("button",{name:"Confirm start array"}).click();
  await expect.poll(()=>actions).toEqual(["start"]);
  await expect(stop).toBeEnabled();await expect(start).toHaveCount(0);
  await stop.click();
  const stopDialog=page.getByRole("dialog").filter({hasText:"Stop array?"});
  await expect(stopDialog).toContainText("interrupt services");
  await stopDialog.getByRole("button",{name:"Cancel"}).click();expect(actions).toEqual(["start"]);
  await stop.click();
  await stopDialog.getByRole("button",{name:"Confirm stop array"}).click();
  await expect.poll(()=>actions).toEqual(["start","stop"]);
  await expect(start).toBeEnabled();
  await start.click();
  state="RECON_DISK";
  await expect(dialog.getByRole("button",{name:"Confirm start array"})).toBeDisabled({timeout:7000});
  await expect(dialog).toContainText("Array status or server changed");
  await dialog.getByRole("button",{name:"Cancel"}).click();
  await expect(start).toHaveCount(0);await expect(stop).toHaveCount(0);
  state="UNKNOWN";
  await expect(page.locator(".storage-overview-capacity strong")).toHaveText("UNKNOWN",{timeout:7000});
  await expect(start).toHaveCount(0);await expect(stop).toHaveCount(0);
  expect(actions).toEqual(["start","stop"]);
});
