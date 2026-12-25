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

async function fixture(page:Page,options:{snapshot?:(url:URL)=>unknown;terminal?:()=>boolean|"fail"}={}){
  const calls:string[]=[];
  await page.route("**/api/**",async route=>{
    const url=new URL(route.request().url()),p=url.pathname;
    calls.push(p+url.search);
    if(p==="/api/overview"){
      expect(url.searchParams.get("part")).toBe("progressive");
      await route.fulfill({json:options.snapshot?.(url)??dashboardSnapshot(null,all("unavailable"))});return;
    }
    const data:Record<string,unknown>={
      "/api/servers/status":{configured:true,...server,scopes:["docker:update_any"],canWrite:true},
      "/api/servers":{activeServerId:server.id,servers:[server]},"/api/settings/app":{themeMode:"dark",accentColor:"#ea580c"},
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
  await expect(page.getByRole("heading",{name:"Loading overview"})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Processor"})).toBeVisible();
  await expect(page.getByText("0%",{exact:true})).toHaveCount(0);
  expect(calls.some(x=>x==="/api/docker"||x==="/api/array"||x==="/api/vms"||x==="/api/shares")).toBe(false);
  phase="identity";
  await expect(page.getByText("Unraid OS 7.4.1")).toBeVisible({timeout:1500});
  await expect(page.getByRole("heading",{name:"Processor"})).toBeVisible();
  await expect(page.getByText("0%",{exact:true})).toHaveCount(0);
  await expect(page.getByText("Loading telemetry…",{exact:true})).toBeVisible();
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
  await expect(page.getByRole("heading",{name:"Docker Overview"})).toBeVisible();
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
  await expect(page.getByText("Showing last known telemetry where available.",{exact:true})).toBeVisible();
  const archive=page.getByRole("button",{name:"Archive notification Fixture notification"});
  await expect(archive).toBeDisabled();
  await expect(page.locator(".dashboard-freshness[data-state=stale] time").first()).toHaveAttribute("datetime",new Date(sampledAt).toISOString());
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Docker Overview"})).toBeVisible();
  await page.getByRole("button",{name:"Dash",exact:true}).click();
  await expect(page.getByText("31%",{exact:true})).toBeVisible({timeout:1500});
  await expect(archive).toBeDisabled();
  mode="ready";
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await expect(archive).toBeEnabled();
  mode="broken";
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("heading",{name:"Native API unavailable"})).toBeVisible();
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
  await expect(page.getByRole("heading",{name:"Native API unavailable"})).toBeVisible();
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
  await expect(page.getByRole("heading",{name:"Native API unavailable"})).toBeVisible();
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
