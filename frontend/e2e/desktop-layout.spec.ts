import { expect, test } from "@playwright/test";

const config = {configured:true,id:"fixture",name:"Demo server",baseUrl:"http://example.invalid",scopes:["docker:update_any"],canWrite:true};
const overview = {
  cpuPercent:37, cpuModel:"Example 12-core CPU",cpuCores:12,cpuThreads:24,cpuSpeedGhz:3.62,
  memoryPercent:48,memoryUsed:"30 GB",memoryTotal:"64 GB",memoryAvailable:"34 GB",memoryCache:"19 GB",memoryFree:"15 GB",
  hostname:"fixture-host",uptime:"14 days",motherboard:"Example motherboard",osDistro:"Unraid",licenseType:"Pro",unraidVersion:"7.4.1",kernelVersion:"6.12.0",
  arrayState:"STARTED",arrayUsagePercent:63,arrayUsed:"36 TB",arrayFree:"21 TB",arrayTotal:"57 TB",
  parity:{status:"completed",progress:100,errors:0,running:false},lastParityCheck:{date:"2026-12-20",duration:"8 hours",speed:"145 MB/s"},
  ups:{devices:[{id:"ups",name:"Example UPS",model:"Example UPS",status:"online",batteryLevel:100,estimatedRuntimeSeconds:900,batteryHealth:"good",inputVoltage:240,outputVoltage:240,loadPercentage:34}]},
  unreadNotifications:{total:1,alert:0,warning:1,info:0},notifications:[{id:"example",type:"warning",title:"Example notification",category:"System",date:"2026-12-20",snippet:"Review the scheduled check."}],
  accessUrls:[{type:"LAN",name:"Example",ipv4:"http://example.invalid",ipv6:"-"}],
};
const containers = [
 { id:"alpha",name:"A very long descriptive container name",image:"example/very-long-repository-name@sha256:"+"a".repeat(64),stateLabel:"RUNNING",status:"running",autoStart:true,iconUrl:"",network:"bridge",endpoint:"-",ports:"-",createdAt:"-" },
 { id:"beta",name:"Background service",image:"example/background",stateLabel:"EXITED",status:"stopped",autoStart:false,iconUrl:"",network:"bridge",endpoint:"-",ports:"-",createdAt:"-" },
];
async function mock(page: import("@playwright/test").Page) {
  const responses: Record<string,unknown> = {
    "/api/servers/status":config, "/api/servers":{activeServerId:"fixture",servers:[config]},
    "/api/settings/app":{themeMode:"dark",accentColor:"orange"}, "/api/overview":overview,
    "/api/docker":{serverId:"fixture",summary:{running:1,stopped:1},organizerSource:"legacy",organizer:[{type:"folder",id:"legacy:media",name:"Service group",children:[{type:"container",containerId:"alpha"}]},{type:"container",containerId:"beta"}],containers},
    "/api/shares":{shares:[]}, "/api/array":{devices:[]}, "/api/vms":{vms:[]},
  };
  await page.route("**/api/**", route => route.fulfill({json:responses[new URL(route.request().url()).pathname] ?? {}}));
  await page.goto("/");
  await expect(page.getByRole("heading",{name:"Usage",exact:true})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Array Health",exact:true})).toBeVisible();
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

test("desktop dashboard uses available columns, top navigation, 5px cards and centered settings",async ({page})=>{
  await page.setViewportSize({width:1440,height:950});
  await mock(page);
  const boxes=await page.locator(".overview-grid > .card").evaluateAll(cards=>cards.map(el=>el.getBoundingClientRect().toJSON()));
  expect(boxes.length).toBeGreaterThan(5);
  expect(Math.abs(boxes[0].y-boxes[1].y)).toBeLessThan(2);
  expect(Math.abs(boxes[1].y-boxes[2].y)).toBeLessThan(2);
  expect(boxes[2].right-boxes[0].left).toBeGreaterThan(1300);
  expect(await page.locator(".overview-grid > .card").first().evaluate(el=>getComputedStyle(el).borderRadius)).toBe("5px");
  const nav=await page.locator(".tabbar").boundingBox();
  expect(nav!.y+nav!.height).toBeLessThanOrEqual(boxes[0].y);
  await centeredCog(page);
  if(process.env.DESKTOP_FIXTURE_SCREENSHOT) await page.screenshot({path:process.env.DESKTOP_FIXTURE_SCREENSHOT,fullPage:true});
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Service group 1/1 running",exact:true}).click();
  const card=page.locator(".docker-container-card").first();
  await expect(card).toContainText("A very long descriptive container name");
  const name=await card.locator(".docker-title").boundingBox(), image=await card.locator(".docker-image").boundingBox(), actions=await card.locator(".docker-card-actions").boundingBox();
  expect(name!.x).toBeLessThan(image!.x);
  expect(image!.x).toBeLessThan(actions!.x);
  expect(Math.abs(name!.y+name!.height/2-(actions!.y+actions!.height/2))).toBeLessThan(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
});

test("phone retains single column, bottom navigation and centered settings",async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mock(page);
  const boxes=await page.locator(".overview-grid > .card").evaluateAll(cards=>cards.map(el=>el.getBoundingClientRect().toJSON()));
  expect(boxes[1].y).toBeGreaterThanOrEqual(boxes[0].bottom);
  expect(boxes[0].x).toBe(boxes[1].x);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
  const nav=await page.locator(".tabbar").boundingBox();
  expect(nav!.y).toBeGreaterThan(700);
  await centeredCog(page);
});
