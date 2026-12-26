import {expect,test,type Page} from "@playwright/test";
import {dashboardSnapshot} from "./overview-fixture";
import existing from "./fixtures/template-editor.json" with {type:"json"};
import adoption from "./fixtures/template-adopt.json" with {type:"json"};
const id="a".repeat(64),rev="b".repeat(64);
const server={id:"demo",name:"Demo",baseUrl:"http://example.test",accentColor:"#9333ea"};
const row={id,name:"Example Media",image:"ghcr.io/example/media:1.4",status:"running",stateLabel:"RUNNING",iconUrl:"",network:"bridge",endpoint:"-",ports:"8090",createdAt:"-",autoStart:true};
async function setup(page:Page,action:"edit"|"adopt"|"compose",requests:Record<string,unknown>[]){
 await page.route("**/api/**",async route=>{
   const p=new URL(route.request().url()).pathname;
   const values:Record<string,unknown>={
     "/api/servers/status":{configured:true,...server,canWrite:true,scopes:["docker:update_any"]},
     "/api/servers":{activeServerId:server.id,servers:[server]},
     "/api/settings/app":{themeMode:"dark",accentColor:server.accentColor},
     "/api/overview":dashboardSnapshot({cpuPercent:12,memoryPercent:20}),
     "/api/docker":{serverId:server.id,summary:{running:1,stopped:0},containers:[row],organizer:null},
   };
   await route.fulfill({json:values[p]??{}});
 });
 await page.route("**/terminal-api/status?*",route=>route.fulfill({json:{host:true,container:true}}));
 await page.route("**/terminal-api/docker-template?*",async route=>{
   const req=route.request().postDataJSON();requests.push(req);
   expect(new URL(route.request().url()).searchParams.get("server")).toBe("demo");
   expect(req.id).toBe(id);expect(route.request().headers()["x-terminal-template"]).toBe("1");
   if(req.action==="load"){
      if(action==="compose")return route.fulfill({status:409,json:{ok:false,error:"Managed by Docker Compose"}});
      return route.fulfill({json:{ok:true,result:{action,view:action==="edit"?existing:adoption.view,revision:rev,templateRevision:action==="edit"?existing.revision:null,warnings:[]}}});
   }
   if(req.action==="directories"){
      const names=req.value==="/mnt/user/ar"?["/mnt/user/archive"]:req.value==="/mnt/user/m"?["/mnt/user/media"]:["/mnt/user/example"];
      return route.fulfill({json:{ok:true,result:names}});
   }
   if(req.action==="save"){
      if(req.changes.some((c:{value?:string})=>c.value==="8081"))return route.fulfill({status:409,json:{ok:false,error:"One or more ports are already in use",conflicts:{"Port:8080/tcp":["Example Web"]}}});
      return route.fulfill({json:{ok:true,result:{status:"saved",containerId:"c".repeat(64)}}});
   }
   throw new Error("Unexpected editor request");
 });
 await page.goto("/");
 await page.getByRole("button",{name:"Docker",exact:true}).click();
 await page.getByRole("button",{name:"Open info for Example Media"}).click();
}
test("Docker detail Edit: advanced switch retains draft, directory autocomplete, port conflict shown, direct Save and exact patch",async({page})=>{
 const requests:Record<string,unknown>[]=[];await setup(page,"edit",requests);
 await page.getByRole("button",{name:"Edit",exact:true}).click();
 const dialog=page.getByRole("dialog",{name:"Edit container"});
 await expect(dialog).toBeVisible();
 const advanced=dialog.getByRole("switch",{name:"Advanced view"});await expect(advanced).not.toBeChecked();
 await expect(dialog.getByText("Access token",{exact:true})).toHaveCount(0);
 await advanced.check();
 await expect(dialog.getByText("Access token",{exact:true})).toBeVisible();
 await advanced.uncheck();
 await expect(dialog.getByText("Access token",{exact:true})).toHaveCount(0);
 await dialog.getByRole("button",{name:"Add path"}).click();
 await dialog.getByLabel("Path 1 target").fill("/archive");
 const host=dialog.getByLabel("Path 1 value");await host.fill("/mnt/user/ar");
 await expect(dialog.getByRole("option",{name:"/mnt/user/archive"})).toBeVisible();
 await host.press("ArrowDown");await host.press("Enter");
 await expect(host).toHaveValue("/mnt/user/archive");
 await dialog.getByLabel("Path 1 mode").selectOption("ro");
 await dialog.getByLabel("Web port",{exact:true}).fill("8081");
 await dialog.getByRole("button",{name:"Save",exact:true}).click();
 await expect(dialog.getByText("Port already used by Example Web")).toBeVisible();
 await expect(dialog.locator(".editor-conflicting-row")).toHaveCount(1);
 await dialog.getByLabel("Web port",{exact:true}).fill("8091");
 await dialog.getByLabel("Image",{exact:true}).fill("ghcr.io/example/media:1.5");
 await expect(dialog.getByText("A changed image may need to be pulled.",{exact:false})).toBeVisible();
 await dialog.getByRole("button",{name:"Save",exact:true}).click();
 await expect(dialog).toHaveCount(0);
 const saves=requests.filter(r=>r.action==="save");expect(saves).toHaveLength(2);
 expect(saves[1]).toMatchObject({id,revision:rev,templateRevision:existing.revision,changes:[
   {kind:"repository",value:"ghcr.io/example/media:1.5"},
   {kind:"set",type:"Port",target:"8080",value:"8091",mode:"tcp"},
   {kind:"add",type:"Path",target:"/archive",value:"/mnt/user/archive",mode:"ro"},
 ]});
 expect(JSON.stringify(saves)).not.toContain("synthetic-private-token");
});
test("mobile Adopt opens same staged form and cancel sends no save; Compose excluded",async({page})=>{
 await page.setViewportSize({width:393,height:852});
 const requests:Record<string,unknown>[]=[];await setup(page,"adopt",requests);
 await page.getByRole("button",{name:"Adopt",exact:true}).click();
 const dialog=page.getByRole("dialog",{name:"Edit container"});
 await expect(dialog.getByText("New template · draft")).toBeVisible();
 await expect(dialog.getByRole("switch",{name:"Advanced view"})).not.toBeChecked();
 await expect(dialog.getByRole("button",{name:"Save",exact:true})).toBeEnabled();
 await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
 expect(requests.filter(r=>r.action==="save")).toHaveLength(0);
});
test("Compose container offers neither Edit nor Adopt",async({page})=>{
 const requests:Record<string,unknown>[]=[];await setup(page,"compose",requests);
 await expect(page.getByText("Managed by Docker Compose")).toBeVisible();
 await expect(page.getByRole("button",{name:"Edit",exact:true})).toHaveCount(0);
 await expect(page.getByRole("button",{name:"Adopt",exact:true})).toHaveCount(0);
});
