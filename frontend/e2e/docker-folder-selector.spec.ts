import {expect,test,type Page} from "@playwright/test";
import {dashboardSnapshot} from "./overview-fixture";

const id="a".repeat(64);
const server={id:"demo",name:"Demo",baseUrl:"http://example.test",accentColor:"#9333ea"};
const folders=[{id:"media",name:"Media"},{id:"tools",name:"Tools"}];

async function setup(page:Page,options:{compose?:boolean;write?:boolean;available?:boolean;noFolderAllowed?:boolean}={}){
  let revision="r1",folderId:string|null="media",loads=0,refreshes=0,conflict=false;
  let gate:Promise<void>|undefined;
  const saves:unknown[]=[];
  const row={id,name:"Example Media",image:"example/media:stable",status:"running",stateLabel:"RUNNING",iconUrl:"",network:"bridge",endpoint:"-",ports:"-",createdAt:"-",autoStart:true,...(options.compose?{composeProject:"project"}:{})};
  const model=()=>({revision,folders,folderId,noFolderAllowed:options.noFolderAllowed!==false});
  await page.context().addCookies([{name:"unpwa_csrf",value:"synthetic-csrf",url:process.env.E2E_BASE_URL??"http://localhost:5173/"}]);
  await page.route("**/api/**",async route=>{
    const p=new URL(route.request().url()).pathname;
    if(p==="/api/docker/folder"){
      expect(route.request().method()).toBe("POST");
      expect(route.request().headers()["x-unraid-server-id"]).toBe(server.id);
      expect(route.request().headers()["x-csrf-token"]).toBe("synthetic-csrf");
      const req=route.request().postDataJSON();
      expect(req.id).toBe(id);
      if(req.action==="folder-load"){
        loads++;
        if(options.available===false)return route.fulfill({status:404,json:{ok:false,error:"Editor unavailable"}});
        return route.fulfill({json:{ok:true,result:model()}});
      }
      expect(req.action).toBe("folder-save");
      saves.push(req);
      if(gate)await gate;
      if(conflict){conflict=false;revision="r3";folderId="media";return route.fulfill({status:409,json:{ok:false,error:"Folder assignments changed. Select again."}});}
      expect(req.revision).toBe(revision);
      folderId=req.folderId;revision="r2";
      return route.fulfill({json:{ok:true,result:model()}});
    }
    if(p==="/api/docker")refreshes++;
    const values:Record<string,unknown>={
      "/api/servers/status":{configured:true,...server,canWrite:options.write!==false,scopes:options.write===false?[]:["docker:update_any"]},
      "/api/servers":{activeServerId:server.id,servers:[server]},
      "/api/settings/app":{themeMode:"dark",accentColor:server.accentColor},
      "/api/overview":dashboardSnapshot({cpuPercent:12,memoryPercent:20}),
      "/api/docker":{serverId:server.id,summary:{running:1,stopped:0},containers:[row],organizer:null},
    };
    await route.fulfill({json:values[p]??{}});
  });
  await page.route("**/terminal-api/status?*",route=>route.fulfill({json:{host:true,container:true}}));
  await page.route("**/terminal-api/docker-template?*",route=>route.fulfill({status:404,json:{ok:false,error:"Editor unavailable"}}));
  await page.goto("/");
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  if(options.compose) await page.getByRole("textbox",{name:"Search containers or folders"}).fill("Example Media");
  await page.getByRole("button",{name:"Open info for Example Media"}).click();
  return {saves,loads:()=>loads,refreshes:()=>refreshes,conflict:()=>{conflict=true;},block:()=>{let release!:()=>void;gate=new Promise<void>(resolve=>{release=resolve;});return release;}};
}
test("folder selection waits for verified write, refreshes inventory, keeps dialog open, reloads conflict",async({page})=>{
  const fixture=await setup(page);
  const folder=page.getByRole("combobox",{name:"Folder"});
  await expect(folder).toHaveValue("media");
  const initialRefreshes=fixture.refreshes();
  const release=fixture.block();
  await folder.selectOption("tools");
  await expect(folder).toBeDisabled();
  await expect(folder).toHaveValue("media");
  await expect.poll(()=>fixture.saves.length).toBe(1);
  expect(fixture.saves[0]).toEqual({id,action:"folder-save",revision:"r1",folderId:"tools"});
  release();
  await expect(folder).toHaveValue("tools");
  await expect(folder).toBeEnabled();
  await expect.poll(fixture.refreshes).toBeGreaterThan(initialRefreshes);
  await expect(page.getByRole("dialog",{name:"Docker details"})).toBeVisible();
  const preConflictLoads=fixture.loads();
  fixture.conflict();
  await folder.selectOption("");
  await expect(page.getByRole("alert")).toContainText("Folder assignments changed");
  await expect.poll(fixture.loads).toBeGreaterThan(preConflictLoads);
  await expect(folder).toHaveValue("media");
  await expect(folder).toBeEnabled();
  await folder.selectOption("");
  await expect(folder).toHaveValue("");
  expect(fixture.saves.at(-1)).toEqual({id,action:"folder-save",revision:"r3",folderId:null});
});
test("no folder option is omitted when server disallows removal",async({page})=>{
  await setup(page,{noFolderAllowed:false});
  const folder=page.getByRole("combobox",{name:"Folder"});
  await expect(folder).toHaveValue("media");
  await expect(folder.getByRole("option",{name:"No folder"})).toHaveCount(0);
});
test("Compose containers do not request folder editor",async({page})=>{
  const f=await setup(page,{compose:true});
  await expect(page.getByRole("combobox",{name:"Folder"})).toHaveCount(0);
  expect(f.loads()).toBe(0);
});
test("read-only containers do not request folder editor",async({page})=>{
  const f=await setup(page,{write:false});
  await expect(page.getByRole("dialog",{name:"Docker details"})).toBeVisible();
  await expect(page.getByRole("combobox",{name:"Folder"})).toHaveCount(0);
  expect(f.loads()).toBe(0);
});
test("unavailable folder API hides selector",async({page})=>{
  const f=await setup(page,{available:false});
  await expect.poll(f.loads).toBeGreaterThan(0);
  await expect(page.getByRole("combobox",{name:"Folder"})).toHaveCount(0);
});
