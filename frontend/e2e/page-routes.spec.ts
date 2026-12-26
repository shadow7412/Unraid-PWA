import {expect,test,type Page} from "@playwright/test";
import {dashboardSnapshot} from "./overview-fixture";

async function setup(page:Page){
  const server={id:"demo",name:"Demo",baseUrl:"http://example.test",accentColor:"orange",canWrite:true,scopes:["docker:update_any"],configured:true};
  const paths:string[]=[];
  await page.context().route("**/api/**",route=>{
    const path=new URL(route.request().url()).pathname;
    paths.push(path);
    const payloads:Record<string,unknown>={
      "/api/servers/status":server,"/api/servers":{activeServerId:server.id,servers:[server]},"/api/settings/app":{themeMode:"dark",accentColor:"orange"},
      "/api/overview":dashboardSnapshot({cpuPercent:17}),
      "/api/array":{state:"STARTED",capacity:{used:"0 B",free:"0 B",total:"0 B",usagePercent:0},parity:{status:"completed",errors:0,progress:100,running:false},devices:[]}, "/api/array/bays":{serverId:server.id,revision:null,layout:{columns:1,bays:[]}}, "/api/array/bays/access":{canEdit:false}, "/api/array/unassigned":{serverId:server.id,source:"plugin",devices:[]}, "/api/shares":{shares:[]}, "/api/vms":{summary:{running:0,stopped:0,paused:0,other:0},vms:[]},
      "/api/docker":{serverId:server.id,summary:{running:1,stopped:0},containers:[{id:"a",name:"Route container",image:"example/demo",stateLabel:"RUNNING",status:"running",iconUrl:"",network:"bridge",endpoint:"-",ports:"-",createdAt:"-",autoStart:false}],organizer:null}
    };
    return route.fulfill({json:payloads[path]??{}});
  });
  await page.context().route("**/terminal-api/status?*",route=>route.fulfill({json:{host:false,container:false}}));
  return paths;
}
test("deep link, reload, Back and Forward select current route and demand only its telemetry",async({page})=>{
  const paths=await setup(page);
  await page.goto("/docker");
  await expect(page.getByRole("heading",{name:"Route container"})).toBeVisible();
  await expect(page.getByRole("link",{name:"Docker",exact:true})).toHaveAttribute("aria-current","page");
  expect(paths.filter(p=>["/api/overview","/api/array","/api/shares","/api/vms"].includes(p))).toEqual([]);
  await page.reload();
  await expect(page.getByRole("heading",{name:"Route container"})).toBeVisible();
  await expect(page).toHaveURL(/\/docker$/);
  await page.getByRole("link",{name:"Shares",exact:true}).click();
  await expect(page).toHaveURL(/\/shares$/);
  await expect.poll(()=>paths.includes("/api/shares")).toBe(true);
  await expect(page.getByRole("link",{name:"Shares",exact:true})).toHaveAttribute("aria-current","page");
  await page.goBack();
  await expect(page).toHaveURL(/\/docker$/);
  await expect(page.getByRole("heading",{name:"Route container"})).toBeVisible();
  await page.getByRole("button",{name:"Open info for Route container"}).click();
  await expect(page.getByRole("dialog",{name:"Docker details"})).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/\/shares$/);
  await page.goBack();
  await expect(page.getByRole("heading",{name:"Route container"})).toBeVisible();
  await expect(page.getByRole("dialog",{name:"Docker details"})).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL(/\/shares$/);
  await page.getByRole("link",{name:"Storage",exact:true}).click();
  await expect(page).toHaveURL(/\/storage$/);
  await expect.poll(()=>paths.includes("/api/array")).toBe(true);
  await page.getByRole("link",{name:"VM",exact:true}).click();
  await expect(page).toHaveURL(/\/vms$/);
  await expect(page.getByRole("heading",{name:"VM Overview"})).toBeVisible();
  await expect.poll(()=>paths.includes("/api/vms")).toBe(true);
  await page.getByRole("link",{name:"Dash",exact:true}).click();
  await expect(page).toHaveURL(/\/$/);
  await expect.poll(()=>paths.includes("/api/overview")).toBe(true);
});
test("canonical paths replace unknown and trailing slash entries; usable links open new tab",async({page,context})=>{
  await setup(page);
  await page.goto("/storage/");
  await expect(page).toHaveURL(/\/storage$/);
  await expect(page.getByRole("link",{name:"Storage",exact:true})).toHaveAttribute("aria-current","page");
  const popup=context.waitForEvent("page");
  await page.getByRole("link",{name:"Docker",exact:true}).click({button:"middle"});
  const child=await popup;
  await expect(child).toHaveURL(/\/docker$/);
  await expect(child.getByRole("heading",{name:"Route container"})).toBeVisible();
  await expect(page).toHaveURL(/\/storage$/);
  await child.close();
  await page.goto("/unknown-route");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link",{name:"Dash",exact:true})).toHaveAttribute("aria-current","page");
  await page.goBack();
  await expect(page).toHaveURL(/\/storage$/);
});
