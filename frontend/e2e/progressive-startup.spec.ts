import {expect,test,type Page} from "@playwright/test";
const server={id:"fixture",name:"Fixture host",baseUrl:"http://fixture.test",accentColor:"#ea580c",trustSelfSigned:false,createdAt:"-"};
const core={serverName:"Fixture host",cpuModel:"Fixture CPU",cpuPercent:31,memoryPercent:48,parity:{status:"unknown"},lastParityCheck:{},ups:{devices:[]},notifications:[],unreadNotifications:{total:0},accessUrls:[],availability:{cpu:true,memory:true,notifications:false,power:false,accessUrls:false}};
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>resolve=r);return{promise,resolve};};
async function fixture(page:Page,options:{coreGate?:Promise<void>;detailsGate?:Promise<void>;failCore?:boolean;terminal?:()=>boolean|"fail"}={}){
  const calls:string[]=[];
  await page.route("**/api/**",async route=>{
    const url=new URL(route.request().url()),p=url.pathname;
    calls.push(p+url.search);
    if(p==="/api/overview"){
      if(url.searchParams.get("part")==="details"){await options.detailsGate;await route.fulfill({json:{...core,notifications:[],unreadNotifications:{total:0},availability:{notifications:true,power:true,accessUrls:true},dockerSummary:{running:7,stopped:2},vmSummary:{running:0,stopped:0}}});return;}
      await options.coreGate;
      if(options.failCore){await route.fulfill({status:503,json:{error:"Native API unavailable"}});return;}
      await route.fulfill({json:core});return;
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
test("cold shell and stable nav are useful before native API; core paints before optional details; inactive views never fetch",async({page})=>{
  const coreGate=deferred(),detailsGate=deferred();
  const calls=await fixture(page,{coreGate:coreGate.promise,detailsGate:detailsGate.promise});
  await page.goto("/");
  await expect(page.getByRole("heading",{name:"Fixture host"})).toBeVisible({timeout:1500});
  await expect(page.getByRole("button",{name:"Docker",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Terminal",exact:true})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Loading overview"})).toBeVisible();
  expect(calls.some(x=>x==="/api/docker"||x==="/api/array"||x==="/api/vms"||x==="/api/shares")).toBe(false);
  coreGate.resolve();
  await expect(page.getByText("Fixture CPU")).toBeVisible({timeout:1500});
  await expect(page.getByText("Loading additional telemetry…")).toBeVisible();
  await expect(page.getByText("Notification information unavailable.")).toBeVisible();
  await expect(page.getByText("7 running / 2 stopped")).toHaveCount(0);
  detailsGate.resolve();
  await expect(page.getByText("7 running / 2 stopped")).toBeVisible();
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Docker Overview"})).toBeVisible();
  expect(calls).toContain("/api/docker");
  expect(calls.some(x=>x==="/api/array"||x==="/api/vms"||x==="/api/shares")).toBe(false);
});

test("native outage keeps configured shell, never invents data, and capability transient failure disables rather than removes navigation",async({page})=>{
  let terminal:boolean|"fail"=true;
  const calls=await fixture(page,{failCore:true,terminal:()=>terminal});
  await page.goto("/");
  await expect(page.getByRole("heading",{name:"Native API unavailable"})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Processor"})).toHaveCount(0);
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
