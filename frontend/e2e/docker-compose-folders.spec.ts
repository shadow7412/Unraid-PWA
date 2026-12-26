import {expect,test,type Page} from "@playwright/test";
import {dashboardSnapshot} from "./overview-fixture";
import {countDockerOrganizer,dockerFolderKey,filterDockerOrganizer,findDockerFolder,folderContainers,projectDockerOrganizer} from "../src/lib/dockerOrganizer";
import type {DockerData,DockerOrganizerNode} from "../src/types";

const row=(id:string,name:string,status:DockerData["containers"][number]["status"],project?:string):DockerData["containers"][number]=>({
  id,name,status,image:"example:"+id,stateLabel:status.toUpperCase(),iconUrl:"",network:"bridge",
  endpoint:"-",ports:"-",createdAt:"-",autoStart:null,
  ...(project!==undefined?{composeProject:project}:{}),
});
const rows=[
  row("a","Worker alpha","running","mail-stack"),
  row("b","Proxy beta","running","mail-stack"),
  row("c","Database gamma","stopped","mail-stack"),
  row("d","Single worker","running","build-stack"),
  row("e","Mail-stack-lookalike","stopped"),
  row("f","Unknown project","unknown","  "),
  row("g","Distinct project","running","mail_stack"),
];
const container=(containerId:string):DockerOrganizerNode=>({type:"container",containerId});
// This explicit ID intentionally collides with the virtual mail-stack ID.
// A root entry and a nested duplicate also precede the actual folder.
const manual:DockerOrganizerNode[]=[
  container("a"),
  {type:"folder",id:"compose:mail-stack",name:"Manual selection",children:[
    {type:"folder",id:"nested",name:"Nested manual",children:[container("a"),container("a"),container("gone")]},
  ]},
  container("b"),container("b"),container("c"),
];
const data=(organizer:DockerData["organizer"]):DockerData=>({
  serverId:"demo",summary:{running:4,stopped:2},containers:rows,organizer,organizerSource:organizer?"legacy":"flat",
});

function deepFreeze<T>(value:T):T {
  if(value&&typeof value==="object"){
    Object.freeze(value);
    for(const child of Object.values(value))deepFreeze(child);
  }
  return value;
}

test("projection preserves explicit nesting, first occurrence order, exact project labels, and never mutates inventory/config",()=>{
  const source=deepFreeze(structuredClone(data(manual)));
  const original=structuredClone(source);
  const nodes=projectDockerOrganizer(source);
  const explicit=findDockerFolder(nodes,"compose:mail-stack")!;
  const compose=findDockerFolder(nodes,"compose:mail-stack","compose")!;
  expect(explicit.name).toBe("Manual selection");
  expect(compose.name).toBe("mail-stack");
  expect(dockerFolderKey(explicit)).not.toBe(dockerFolderKey(compose));
  expect(folderContainers(explicit,source).map(item=>item.id)).toEqual(["a"]);
  expect(folderContainers(compose,source).map(item=>item.id)).toEqual(["b","c"]);
  expect(countDockerOrganizer(nodes)).toBe(rows.length);
  expect(nodes.map(node=>node.type==="folder"?node.name:node.containerId)).toEqual(["Manual selection","mail-stack","build-stack","e","f","mail_stack"]);
  expect(findDockerFolder(nodes,"compose:build-stack","compose")?.children).toEqual([container("d")]);
  expect(findDockerFolder(nodes,"compose:mail_stack","compose")?.children).toEqual([container("g")]);
  const filtered=filterDockerOrganizer(source,"proxy beta",nodes);
  expect(countDockerOrganizer(filtered)).toBe(1);
  expect(findDockerFolder(filtered,"compose:mail-stack","compose")?.children).toEqual([container("b")]);
  // Project-name search also finds explicitly placed members without relocating them.
  expect(countDockerOrganizer(filterDockerOrganizer(source,"mail-stack",nodes))).toBe(4);
  expect(source).toEqual(original);
});

async function mock(page:Page,getLayout:()=>DockerData["organizer"]){
  const requests:{method:string;path:string}[]=[];
  await page.route("**/api/**",async route=>{
    const path=new URL(route.request().url()).pathname;
    requests.push({method:route.request().method(),path});
    const payloads:Record<string,unknown>={
      "/api/servers/status":{configured:true,id:"demo",name:"Demo",baseUrl:"http://example.test",scopes:["docker:update_any"],canWrite:true},
      "/api/servers":{activeServerId:"demo",servers:[{id:"demo",name:"Demo",baseUrl:"http://example.test",accentColor:"orange"}]},
      "/api/settings/app":{themeMode:"dark",accentColor:"orange"},
      "/api/overview":dashboardSnapshot({}),
      "/api/docker":data(getLayout()),
    };
    if(path==="/api/docker"&&route.request().headers()["x-unraid-docker-progressive"]==="1"){
      await route.fulfill({json:{docker:data(getLayout()),refreshing:false,updatedAt:Date.now(),stale:false,organizerRefreshing:false}});
    }else{
      await route.fulfill({json:payloads[path]??{}});
    }
  });
  await page.route("**/terminal-api/status?*",route=>route.fulfill({json:{host:false,container:false}}));
  await page.goto("/");
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await expect(page.getByRole("region",{name:"Docker overview"})).toBeVisible();
  return requests;
}

test("Compose tiles collapse independently of an explicit colliding ID; counts, search and per-container details work without config writes",async({page})=>{
  await page.setViewportSize({width:320,height:744});
  const requests=await mock(page,()=>manual);
  const explicit=page.getByRole("button",{name:"Manual selection 1/1 running"});
  const nested=page.getByRole("button",{name:"Nested manual 1/1 running"});
  const compose=page.getByRole("button",{name:"mail-stack Compose 1/2 running"});
  const singleton=page.getByRole("button",{name:"build-stack Compose 1/1 running"});
  await expect(explicit).toHaveAttribute("aria-expanded","false");
  await expect(compose).toHaveAttribute("aria-expanded","false");
  await expect(singleton).toBeVisible();
  await expect(page.getByRole("heading",{name:"Mail-stack-lookalike",exact:true})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Unknown project",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Actions for Manual selection"})).toBeVisible();
  await expect(page.getByRole("button",{name:"Actions for mail-stack"})).toHaveCount(0);
  await compose.click();
  await expect(explicit).toHaveAttribute("aria-expanded","false");
  await expect(page.getByRole("heading",{name:"Proxy beta",exact:true})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Database gamma",exact:true})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Worker alpha",exact:true})).toHaveCount(0);
  await explicit.click();
  await nested.click();
  await expect(page.getByRole("heading",{name:"Worker alpha",exact:true})).toHaveCount(1);
  await expect(compose).toHaveAttribute("aria-expanded","true");
  const search=page.getByRole("textbox",{name:"Search containers or folders"});
  await search.fill("proxy beta");
  await expect(compose).toHaveAttribute("aria-expanded","true");
  await expect(compose).toHaveText(/1\/2 running/);
  await expect(page.getByText("1 results",{exact:true})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Database gamma",exact:true})).toHaveCount(0);
  await search.fill("mail-stack");
  await expect(page.getByText("4 results",{exact:true})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Worker alpha",exact:true})).toHaveCount(1);
  await expect(page.getByRole("heading",{name:"Proxy beta",exact:true})).toHaveCount(1);
  await search.clear();
  await expect(compose).toHaveAttribute("aria-expanded","true");
  await page.getByRole("button",{name:"Open info for Proxy beta"}).click();
  await expect(page.getByRole("dialog",{name:"Docker details"})).toBeVisible();
  await page.getByRole("button",{name:"Close docker details dialog"}).click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.setViewportSize({width:1280,height:900});
  await expect(compose).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(requests.filter(r=>r.method!=="GET")).toEqual([]);
});

test("a progressive organizer arriving later gets priority without resetting an open Compose group or duplicating its members",async({page})=>{
  let layout:DockerData["organizer"]=null;
  const requests=await mock(page,()=>layout);
  const before=page.getByRole("button",{name:"mail-stack Compose 2/3 running"});
  await expect(before).toBeVisible();
  await before.click();
  await expect(page.getByRole("heading",{name:"Worker alpha",exact:true})).toBeVisible();
  layout=manual;
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  const after=page.getByRole("button",{name:"mail-stack Compose 1/2 running"});
  await expect(after).toHaveAttribute("aria-expanded","true");
  await expect(page.getByRole("heading",{name:"Worker alpha",exact:true})).toHaveCount(0);
  await expect(page.getByRole("heading",{name:"Proxy beta",exact:true})).toHaveCount(1);
  const explicit=page.getByRole("button",{name:"Manual selection 1/1 running"});
  await expect(explicit).toHaveAttribute("aria-expanded","false");
  await explicit.click();
  await page.getByRole("button",{name:"Nested manual 1/1 running"}).click();
  await expect(page.getByRole("heading",{name:"Worker alpha",exact:true})).toHaveCount(1);
  expect(requests.filter(r=>r.method!=="GET")).toEqual([]);
});
