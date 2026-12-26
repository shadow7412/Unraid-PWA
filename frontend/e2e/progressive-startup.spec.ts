import {expect,test,type Page} from "@playwright/test";
import {dashboardSections,dashboardSnapshot,type FixtureSection} from "./overview-fixture";

const server={id:"fixture",name:"Fixture host",baseUrl:"http://fixture.test",accentColor:"#ea580c",trustSelfSigned:false,createdAt:"-"};
const identity={serverName:"Fixture host",unraidVersion:"7.4.1"};
const totals={cpuPercent:31,memoryPercent:48,availability:{cpu:true,memory:true}};
const details={cpuModel:"Fixture CPU",dockerSummary:{running:7,stopped:2},vmSummary:{running:0,stopped:0},cpuThreads:8};
const notification={id:"n1",type:"warning",title:"Fixture notification",category:"warning",date:"2026-12-20",snippet:"Fixture text"};
const section=(state:FixtureSection["state"],updatedAt:number|null=null):FixtureSection=>({state,updatedAt});
const all=(state:FixtureSection["state"],updatedAt:number|null=null)=>Object.fromEntries(dashboardSections.map(key=>[key,section(state,updatedAt)]));
const partial=(overview:unknown,ready:string[])=>dashboardSnapshot(overview,{...all("loading"),...Object.fromEntries(ready.map(key=>[key,section("ready",Date.now())]))},true);

async function fixture(page:Page,options:{snapshot?:(url:URL)=>unknown;terminal?:()=>boolean|"fail";server?:()=>typeof server;scopes?:()=>string[]}={}){
  const calls:string[]=[];
  await page.route("**/api/**",async route=>{
    const url=new URL(route.request().url()),p=url.pathname;
    calls.push(p+url.search);
    if(p==="/api/overview"){
      expect(url.searchParams.get("part")).toBe("progressive");
      await route.fulfill({json:options.snapshot?.(url)??dashboardSnapshot(null,all("unavailable"))});return;
    }
    const current=options.server?.()??server;
    const data:Record<string,unknown>={
      "/api/servers/status":{configured:true,...current,scopes:options.scopes?.()??["docker:update_any"],canWrite:true},
      "/api/servers":{activeServerId:current.id,servers:[current]},"/api/settings/app":{themeMode:"dark",accentColor:"#ea580c"},
      "/api/docker":{serverId:server.id,summary:{running:0,stopped:0},containers:[],organizer:null},
      "/api/array":{state:"STARTED",capacity:{used:"1 TB",free:"2 TB",total:"3 TB",usagePercent:33},parity:{status:"unknown"},devices:[]},
      "/api/shares":{shares:[]},"/api/vms":{summary:{running:0,stopped:0,other:0,paused:0},vms:[]},
    };
    await route.fulfill({json:data[p]??{}});
  });
  await page.route("**/terminal-api/status?*",async route=>{
    const state=options.terminal?.()??true;
    if(state==="fail"){await route.fulfill({status:503});return;}
    await route.fulfill({json:{host:state,container:state}});
  });
  return calls;
}

test("configured shell first, independent identity/totals paint, no inactive-view or collapsed-core fetch",async({page})=>{
  let phase:"cold"|"identity"|"totals"|"complete"="cold";
  const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
  const calls=await fixture(page,{snapshot:url=>{
    switch(phase){
      case "cold":return partial(null,[]);
      case "identity":return partial(identity,["identity"]);
      case "totals":return partial({...identity,...totals},["identity","totals"]);
      case "complete":return dashboardSnapshot({...identity,...totals,...details,
        dashboard:{cpu:{logicalLoads:url.searchParams.get("cores")==="1"?[22,48]:[]}}},
      {cores:section(url.searchParams.get("cores")==="1"?"ready":"unavailable",url.searchParams.get("cores")==="1"?Date.now():null)});
    }
  }});
  await page.goto("/");
  await expect(page.getByRole("heading",{name:"Fixture host"})).toBeVisible({timeout:1500});
  await expect(page.getByRole("button",{name:"Docker",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Terminal",exact:true})).toBeVisible();
  await expect(page.locator(".header-status")).toContainText("connecting");
  await expect(page.getByRole("heading",{name:"Processor"})).toBeVisible();
  await expect(page.getByText("0%",{exact:true})).toHaveCount(0);
  expect(calls.some(x=>x==="/api/docker"||x==="/api/array"||x==="/api/vms"||x==="/api/shares")).toBe(false);
  phase="identity";
  await expect(page.getByText("Unraid OS 7.4.1")).toBeVisible({timeout:1500});
  await expect(page.getByRole("heading",{name:"Processor"})).toBeVisible();
  await expect(page.getByText("0%",{exact:true})).toHaveCount(0);
  await expect(page.locator(".dashboard-card-age").filter({hasText:"Loading…"}).first()).toBeVisible();
  phase="totals";
  await expect(page.getByText("31%",{exact:true})).toBeVisible({timeout:1500});
  await expect(page.getByText("48%",{exact:true})).toBeVisible();
  await expect(page.getByText("Fixture CPU")).toHaveCount(0);
  await expect(page.getByText("Notification information unavailable.")).toBeVisible();
  await expect(page.getByText("7 running / 2 stopped")).toHaveCount(0);
  phase="complete";
  await expect(page.getByText("Fixture CPU")).toBeVisible({timeout:1500});
  await expect(page.getByText("7 running / 2 stopped")).toBeVisible();
  expect(calls.filter(x=>x.startsWith("/api/overview")).every(x=>x.includes("cores=0"))).toBe(true);
  await page.getByText("Logical CPUs (8)",{exact:true}).click();
  await expect(page.getByText("CPU 0 · 22%")).toBeVisible({timeout:1500});
  expect(calls.some(x=>x.includes("cores=1"))).toBe(true);
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await expect(page.getByRole("region",{name:"Docker overview"})).toBeVisible();
  expect(calls).toContain("/api/docker");
  expect(calls.some(x=>x==="/api/array"||x==="/api/vms"||x==="/api/shares")).toBe(false);
  expect(errors).toEqual([]);
});

test("cached dashboard paints on return, labels stale values and disables notification mutation until fresh",async({page})=>{
  let mode:"stale"|"ready"|"broken"="stale";
  const sampledAt=Date.now()-120000;
  const calls=await fixture(page,{snapshot:()=>{
    if(mode==="broken")return {error:"unexpected response"};
    return dashboardSnapshot({...identity,...totals,notifications:[notification],unreadNotifications:{total:1,warning:1,info:0,alert:0}},{
      ...all(mode==="stale"?"stale":"ready",sampledAt),cores:section("unavailable")
    });
  }});
  await page.goto("/");
  await expect(page.getByText("31%",{exact:true})).toBeVisible({timeout:1500});
  await expect(page.locator(".dashboard-card-age[data-state=aged]").first()).toContainText("Refreshed 2m ago");
  const archive=page.getByRole("button",{name:"Archive notification Fixture notification"});
  await expect(archive).toBeDisabled();
  await expect(page.locator(".dashboard-card-age[data-state=aged] time").first()).toHaveAttribute("datetime",new Date(sampledAt).toISOString());
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await expect(page.getByRole("region",{name:"Docker overview"})).toBeVisible();
  await page.getByRole("button",{name:"Dash",exact:true}).click();
  await expect(page.getByText("31%",{exact:true})).toBeVisible({timeout:1500});
  await expect(archive).toBeDisabled();
  mode="ready";
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await expect(archive).toBeEnabled();
  mode="broken";
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator(".header-status")).toContainText("API unavailable");
  await expect(page.getByText("31%",{exact:true})).toBeVisible();
  await expect(archive).toBeDisabled();
  mode="ready";
  await page.getByRole("button",{name:"Retry",exact:true}).click();
  await expect(archive).toBeEnabled();
  expect(calls.some(x=>x.includes("/archive"))).toBe(false);
});

test("native outage keeps configured shell, never invents data, and capability transient failure disables rather than removes navigation",async({page})=>{
  let terminal:boolean|"fail"=true;
  const calls=await fixture(page,{terminal:()=>terminal});
  await page.goto("/");
  await expect(page.locator(".header-status")).toContainText("API unavailable");
  await expect(page.getByRole("heading",{name:"Processor"})).toBeVisible();
  await expect(page.getByText("0%",{exact:true})).toHaveCount(0);
  const nav=page.getByRole("button",{name:"Terminal",exact:true});
  await expect(nav).toBeEnabled();
  expect(calls.some(x=>x.includes("part=details")||x==="/api/docker"||x==="/api/array")).toBe(false);
  terminal="fail";
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await expect(nav).toBeDisabled();
  await expect(nav).toBeVisible();
  terminal=true;
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await expect(nav).toBeEnabled();
  terminal=false;
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await expect(nav).toHaveCount(0);
  await expect(page.locator(".header-status")).toContainText("API unavailable");
});

test("missing or null nested telemetry cannot blank the configured dashboard",async({page})=>{
  const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
  await fixture(page,{snapshot:()=>dashboardSnapshot({
    ...identity,cpuPercent:null,memoryPercent:null,cpuCores:null,cpuThreads:null,cpuSpeedGhz:null,
    arrayUsagePercent:null,parity:null,ups:null,notifications:null,unreadNotifications:null,
    dashboard:{board:null,system:undefined,cpu:null,interfaces:null,gpu:null},
  },{cores:section("unavailable")})});
  await page.goto("/");
  await expect(page.getByRole("heading",{name:"Fixture host"})).toBeVisible();
  for(const heading of ["Processor","Parity","Power","Notifications","Interface"])await expect(page.getByRole("heading",{name:heading,exact:true})).toBeVisible();
  await expect(page.getByText("0%",{exact:true})).toHaveCount(0);
  await expect(page.getByText("0 errors",{exact:true})).toHaveCount(0);
  await expect(page.getByText("Notification counts unavailable.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("partial notification counts are useful without inventing an empty list or enabling invalid archive",async({page})=>{
  let hasList=false;
  await fixture(page,{snapshot:()=>dashboardSnapshot({
    ...identity,unreadNotifications:{total:3,warning:2,alert:1,info:0},
    availability:{notifications:hasList},notifications:hasList?[{...notification,id:"-",date:"-"}]:[],
  },{cores:section("unavailable")})});
  await page.goto("/");
  await expect(page.getByText("Notification information unavailable.")).toBeVisible();
  await expect(page.getByRole("heading",{name:"Notifications"}).locator("..").getByText("3",{exact:true})).toBeVisible();
  await expect(page.getByText("No active warnings/alerts.")).toHaveCount(0);
  hasList=true;
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("button",{name:"Archive notification Fixture notification"})).toBeDisabled();
  await expect(page.getByText("Invalid Date")).toHaveCount(0);
});

for(const viewport of [{width:1360,height:900},{width:390,height:844}]){
  test(`dashboard card positions remain stable when age passes ten seconds and telemetry disappears (${viewport.width}px)`,async({page})=>{
    await page.setViewportSize(viewport);
    const sampledAt=Date.now();
    await page.clock.install({time:new Date(sampledAt+8000)});
    await page.clock.pauseAt(new Date(sampledAt+9000));
    let phase:"ready"|"restart"|"partial"|"broken"|"recovered"="ready";
    let freshAt=sampledAt;
    const real={...identity,...totals,...details,
      availability:{cpu:true,memory:true,notifications:true,power:true,accessUrls:true},
      motherboard:"Fixture board",cpuCores:4,cpuSpeedGhz:3.2,kernelVersion:"6.12",uptime:"3 days",
      memoryUsed:"3 GB",memoryTotal:"8 GB",memoryFree:"5 GB",arrayState:"Started",arrayUsed:"1 TB",arrayTotal:"3 TB",arrayFree:"2 TB",arrayUsagePercent:33,
      parity:{status:"Completed",errors:0,progress:100,running:false},lastParityCheck:{date:"2026-12-20",duration:"2 hours",speed:"100 MB/s"},
      notifications:[notification],unreadNotifications:{total:1,warning:1,info:0,alert:0},
      dashboard:{system:{manufacturer:"Fixture",model:"Server",architecture:"x64",uefi:true},board:{version:"1.0",memorySlots:4,maximumMemory:"64 GB"},
        cpu:{socket:"AM4",packageTempC:45,packagePowerW:56,logicalLoads:[]},
        interfaces:[{name:"eth0",description:"LAN",speedMbps:1000,mtu:1500,duplex:"full",state:"up",virtual:false,primary:true,ipv4:["192.0.2.1"]}],
        gpu:[{id:"gpu",vendor:"Fixture GPU",type:"VGA",product:"Model"}],apiIdentity:"fixture-user",diskLocations:null},
      ups:{devices:[]},accessUrls:[],
    };
    const sampled=(time:number)=>({...all("ready",time),cores:section("unavailable")});
    await fixture(page,{snapshot:()=>{
      if(phase==="broken")return {error:"invalid snapshot"};
      if(phase==="restart")return dashboardSnapshot(null,all("loading"),true);
      if(phase==="partial")return dashboardSnapshot({...identity,cpuPercent:51,memoryPercent:48,
        memoryUsed:real.memoryUsed,memoryTotal:real.memoryTotal,memoryFree:real.memoryFree,availability:{cpu:true,memory:true}},
        {...all("loading"),totals:section("ready",freshAt)},true);
      return dashboardSnapshot(phase==="recovered"?{...real,cpuPercent:51}:real,sampled(freshAt));
    }});
    await page.goto("/");
    const processor=page.locator(".native-dashboard > .dashboard-column > .card").filter({has:page.getByRole("heading",{name:"Processor",exact:true})});
    const archive=page.getByRole("button",{name:"Archive notification Fixture notification"});
    const age=processor.locator(".dashboard-card-age");
    await expect(processor.getByText("31%",{exact:true})).toBeVisible();
    await expect(archive).toBeEnabled();
    await expect(age).toHaveAttribute("data-state","fresh");
    const geometry=()=>page.locator(".native-dashboard > .dashboard-column > .card").evaluateAll(cards=>cards.map(card=>{
      const {x,y,width,height}=card.getBoundingClientRect();
      return [x,y,width,height].map(v=>Math.round(v*10)/10);
    }));
    // Settle card entrance animations, still at or before the age threshold.
    await page.clock.runFor(1000);
    await expect(age).toHaveAttribute("data-state","fresh");
    // CSS animations use the compositor clock, not Playwright's mocked Date.
    await page.locator(".native-dashboard > .dashboard-column > .card").evaluateAll(cards=>Promise.all(cards.flatMap(card=>card.getAnimations()).map(animation=>animation.finished.catch(()=>{}))));
    const initial=await geometry();
    await page.clock.runFor(1000);
    await expect(age).toHaveText("Refreshed 11s ago");
    expect(await geometry()).toEqual(initial);
    await expect(age.locator("time")).toHaveAttribute("datetime",new Date(sampledAt).toISOString());
    const refresh=()=>page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    phase="restart";
    await refresh();
    await expect(archive).toBeDisabled();
    await expect(processor.getByText("31%",{exact:true})).toBeVisible();
    await expect(page.getByText("Fixture board",{exact:true})).toBeVisible();
    await expect(page.getByText("fixture-user",{exact:true})).toBeVisible();
    await expect(age.locator("time")).toHaveAttribute("datetime",new Date(sampledAt).toISOString());
    expect(await geometry()).toEqual(initial);
    phase="partial";
    freshAt=await page.evaluate(()=>Date.now());
    await refresh();
    await expect(processor.getByText("51%",{exact:true})).toBeVisible();
    await expect(page.getByText("Fixture CPU",{exact:true})).toBeVisible();
    await expect(page.getByText("1 TB",{exact:true})).toBeVisible();
    await expect(archive).toBeDisabled();
    // The fresh CPU sample is not aged by older static hardware/other fields.
    await expect(age).toHaveAttribute("data-state","fresh");
    expect(await geometry()).toEqual(initial);
    phase="broken";
    await refresh();
    await expect(page.locator(".header-status")).toContainText("API unavailable");
    await expect(page.getByRole("button",{name:"Retry",exact:true})).toBeVisible();
    await expect(processor.getByText("51%",{exact:true})).toBeVisible();
    await expect(archive).toBeDisabled();
    expect(await geometry()).toEqual(initial);
    phase="recovered";
    freshAt=await page.evaluate(()=>Date.now());
    await page.getByRole("button",{name:"Retry",exact:true}).click();
    await expect(archive).toBeEnabled();
    await expect(age).toHaveAttribute("data-state","fresh");
    expect(await geometry()).toEqual(initial);
    // A browser disconnect, then a reconnect to an empty BFF cache must
    // retain the same values, timestamps and card positions.
    await page.evaluate(()=>window.dispatchEvent(new Event("offline")));
    await expect(page.locator(".header-status")).toContainText("offline");
    await expect(archive).toBeDisabled();
    await expect(processor.getByText("51%",{exact:true})).toBeVisible();
    expect(await geometry()).toEqual(initial);
    phase="restart";
    await page.evaluate(()=>window.dispatchEvent(new Event("online")));
    await expect(page.locator(".header-status")).toContainText("connecting");
    await expect(processor.getByText("51%",{exact:true})).toBeVisible();
    await expect(archive).toBeDisabled();
    expect(await geometry()).toEqual(initial);
  });
}

test("visibility refresh arriving during a configuration request is coalesced, not lost",async({page})=>{
  let current=server;
  await fixture(page,{server:()=>current});
  let release!:()=>void;
  let entered!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const started=new Promise<void>(resolve=>{entered=resolve;});
  let calls=0;
  await page.route("**/api/servers",async route=>{
    const original=current;
    if(++calls===1){entered();await gate;}
    await route.fulfill({json:{activeServerId:original.id,servers:[original]}});
  });
  await page.goto("/");
  await started;
  await expect(page.getByRole("heading",{name:"Fixture host"})).toBeVisible();
  current={...server,id:"other",name:"Other server",baseUrl:"http://other.test"};
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  release();
  await expect(page.getByRole("heading",{name:"Other server"})).toBeVisible({timeout:1500});
  await expect.poll(()=>calls).toBe(2);
});

test("real same-profile unavailable replacement clears only its section; profile/scope changes discard retained samples",async({page})=>{
  let current=server;
  let scopes=["docker:update_any"];
  let phase:"ready"|"blank"|"unavailable"="ready";
  await fixture(page,{server:()=>current,scopes:()=>scopes,snapshot:()=>{
    if(phase==="blank")return dashboardSnapshot(null,all("unavailable"));
    if(phase==="unavailable")return dashboardSnapshot({
      cpuPercent:null,memoryPercent:null,availability:{cpu:false,memory:false},
    },{...all("loading"),totals:section("ready",Date.now())},true);
    return dashboardSnapshot({...identity,...totals,notifications:[notification],unreadNotifications:{total:1,warning:1,info:0,alert:0}},
      {...all("ready",Date.now()),cores:section("unavailable")});
  }});
  await page.goto("/");
  await expect(page.getByText("31%",{exact:true})).toBeVisible();
  const archive=page.getByRole("button",{name:"Archive notification Fixture notification"});
  await expect(archive).toBeEnabled();
  const refresh=()=>page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  phase="unavailable";
  await refresh();
  await expect(page.getByText("31%",{exact:true})).toHaveCount(0);
  await expect(archive).toBeDisabled();
  await expect(page.getByText("Fixture notification",{exact:true})).toBeVisible();
  // Scope change on the same configured profile clears all prior samples.
  phase="blank";scopes=["docker:read_any"];
  await refresh();
  await expect(page.getByText("Fixture notification",{exact:true})).toHaveCount(0);
  await expect(page.getByText("0%",{exact:true})).toHaveCount(0);
  await expect(page.locator(".dashboard-card-age[data-state=unsampled]").first()).toHaveText("Unavailable");
  phase="ready";
  await refresh();
  await expect(page.getByText("31%",{exact:true})).toBeVisible();
  phase="blank";
  current={...server,id:"other",name:"Other server",baseUrl:"http://other.test"};
  await refresh();
  await expect(page.getByRole("heading",{name:"Other server"})).toBeVisible();
  await expect(page.getByText("31%",{exact:true})).toHaveCount(0);
  await expect(page.getByText("Fixture notification",{exact:true})).toHaveCount(0);
  await expect(page.locator(".dashboard-card-age[data-state=unsampled]").first()).toHaveText("Unavailable");
});


test("WebSocket telemetry paints server pushes without browser data polling; changing view closes subscription and failure falls back",async({page,context,baseURL})=>{
  const base=new URL(baseURL??"http://localhost:5173");
  await context.addCookies([{name:"unpwa_csrf",value:"fixture-csrf",domain:base.hostname,path:"/"}]);
  const calls=await fixture(page,{snapshot:()=>dashboardSnapshot({...identity,...totals})});
  let selected="overview",opens=0,closed=0;
  const requested:string[]=[];
  await page.route("**/api/telemetry/ticket",async route=>{
    const payload=route.request().postDataJSON();
    expect(route.request().headers()["x-csrf-token"]).toBe("fixture-csrf");
    expect(payload.serverId).toBe(server.id);
    selected=payload.view;requested.push(selected);
    await route.fulfill({json:{ticket:"synthetic-ticket-"+requested.length}});
  });
  let current:import("@playwright/test").WebSocketRoute|undefined;
  await page.routeWebSocket("**/api/telemetry/ws",ws=>{
    const view=selected;opens++;current=ws;ws.onClose(()=>closed++);
    ws.send(JSON.stringify({type:"session",id:"fixture-session-"+opens}));
    if(view==="overview")ws.send(JSON.stringify({type:"snapshot",serverId:server.id,view,value:partial(identity,["identity"])}));
    else if(view==="docker")ws.send(JSON.stringify({type:"snapshot",serverId:server.id,view,value:{docker:{serverId:server.id,summary:{running:1,stopped:0},containers:[{id:"c",name:"Socket fixture",image:"fixture/app",status:"running",stateLabel:"RUNNING",iconUrl:"",network:"bridge",endpoint:"-",ports:"-",createdAt:"-",autoStart:null}],organizer:null},refreshing:false,stale:false,organizerRefreshing:false,updatedAt:Date.now()}}));
  });
  await page.goto("/");
  await expect(page.getByText("Unraid OS 7.4.1")).toBeVisible();
  await expect.poll(()=>opens).toBe(1);
  current!.send(JSON.stringify({type:"snapshot",serverId:server.id,view:"overview",value:dashboardSnapshot({...identity,...totals})}));
  await expect(page.getByText("31%",{exact:true})).toBeVisible();
  current!.send(JSON.stringify({type:"delta",serverId:server.id,view:"overview",patch:[{path:["overview","cpuPercent"],value:42},{path:["sections","totals","updatedAt"],value:Date.now()}]}));
  await expect(page.getByText("42%",{exact:true})).toBeVisible();
  expect(calls.some(x=>x.startsWith("/api/overview"))).toBe(false);
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Socket fixture"})).toBeVisible();
  await expect.poll(()=>closed).toBeGreaterThanOrEqual(1);
  expect(requested).toEqual(["overview","docker"]);
  expect(calls).not.toContain("/api/docker");
  current!.close({code:1011,reason:"fixture outage"});
  await expect.poll(()=>calls.includes("/api/docker")).toBe(true);
  await expect(page.getByRole("region",{name:"Docker overview"})).toBeVisible();
});

test("processor age uses real CPU load rather than old static metadata or separately sampled package temperature",async({page})=>{
 const now=Date.now();await page.clock.install({time:new Date(now)});
 let cpu=31,stamp=now;
 const o={...identity,...totals,...details,cpuModel:"Fixture CPU",cpuCores:4,cpuThreads:8,
   availability:{cpu:true,memory:true},dashboard:{cpu:{socket:"AM4",packageTempC:45,logicalLoads:[]}}};
 await fixture(page,{snapshot:()=>dashboardSnapshot({...o,cpuPercent:cpu},{
   ...all("ready",stamp),hardware:section("ready",now-420_000),board:section("ready",now-420_000),
   package:section("ready",now-20_000),cores:section("unavailable")
 })});
 await page.goto("/");
 const processor=page.locator(".dashboard-processor"),age=processor.locator(".dashboard-card-age");
 await expect(processor.getByText("31%",{exact:true})).toBeVisible();
 await expect(processor.getByText("Fixture CPU",{exact:true})).toBeVisible();
 await expect(age).toHaveAttribute("data-state","fresh");
 await expect(processor.locator(".dashboard-sensor-age")).toHaveAttribute("data-state","aged");
 await page.clock.runFor(11_000);
 await expect(age).toHaveAttribute("data-state","aged");
 cpu=67;stamp=await page.evaluate(()=>Date.now());
 await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
 await expect(processor.getByText("67%",{exact:true})).toBeVisible();
 await expect(age).toHaveAttribute("data-state","fresh");
 await expect(processor.getByText("Fixture CPU",{exact:true})).toBeVisible();
});
