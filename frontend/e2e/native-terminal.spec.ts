import { expect, test, type Page } from "@playwright/test";

type Setup = {
  baseUrl?: string;
  write?: boolean;
  status?: "running" | "stopped" | "unknown";
  name?: string;
  logout?: () => boolean;
  changedServer?: () => boolean;
  changedContainer?: () => boolean;
  redirect?: boolean;
};
async function fixture(page: Page, config: Setup = {}) {
  const baseUrl = config.baseUrl ?? "https://native.example.test";
  const recorded: {url:string;origin:string|undefined;referer:string|undefined;method:string}[] = [];
  const row = { id:"docker-demo", name:config.name ?? "Exact_Container", status:config.status ?? "running",
    stateLabel:"RUNNING", image:"example/demo:stable", iconUrl:"", network:"bridge", endpoint:"https://untrusted.example.test",
    ports:"-",createdAt:"-",autoStart:true };
  const server = { id:"demo",name:"Demo", baseUrl, accentColor:"orange", trustSelfSigned:false, createdAt:"-" };
  await page.route("**/api/**", async route => {
    const url=new URL(route.request().url());
    const check = url.searchParams.has("nativeHandoff");
    if (check && config.logout?.()) {
      await route.fulfill({status:401,contentType:"application/json",body:'{"error":"Unauthorized"}'});
      return;
    }
    if (check && config.redirect) {
      await route.fulfill({status:302,headers:{location:"https://auth.example.test/login"}});
      return;
    }
    const payloads:Record<string,unknown> = {
      "/api/servers/status": {configured:true,...server, id:check && config.changedServer?.() ? "other" : server.id, scopes:config.write===false?["read:docker"]:["docker:update_any"], canWrite:config.write!==false },
      "/api/servers": {activeServerId:server.id,servers:[server]},
      "/api/settings/app": {themeMode:"dark",accentColor:"orange"},
      "/api/overview": { cpuPercent:0,memoryPercent:0,parity:{status:"unknown"},lastParityCheck:{},ups:{devices:[]},unreadNotifications:{total:0},notifications:[],accessUrls:[] },
      "/api/array":{devices:[]}, "/api/shares":{shares:[]}, "/api/vms":{vms:[]},
      "/api/docker":{summary:{running:1,stopped:0},containers:[check && config.changedContainer?.()?{...row,name:"Replacement"}:row],organizer:null,serverId:server.id},
    };
    await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(payloads[url.pathname]??{})});
  });
  // Synthetic native route. Never connects to any real console or server.
  await page.route("https://native.example.test/**",async route=>{
    const headers=route.request().headers();
    recorded.push({url:route.request().url(),origin:headers.origin,referer:headers.referer,method:route.request().method()});
    await route.fulfill({status:401,contentType:"text/html",body:"<h1>Native Unraid sign-in required</h1>"});
  });
  await page.route("https://auth.example.test/**",route=>route.abort());
  await page.goto("/");
  await expect(page.getByRole("button",{name:"Terminal",exact:true})).toBeVisible();
  return recorded;
}

test("host tab verifies the live PWA session, then native Unraid authenticates independently",async({page})=>{
  await page.setViewportSize({width:320,height:700});
  const recorded=await fixture(page);
  await page.getByRole("button",{name:"Terminal",exact:true}).click();
  await expect(page.getByText("Host terminal",{exact:true})).toBeVisible();
  await expect(page.getByText(/privileged host shell/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await expect(page.getByRole("button",{name:"Open native host terminal"})).toBeEnabled();
  await page.getByRole("button",{name:"Open native host terminal"}).click();
  await expect(page.getByRole("heading",{name:"Native Unraid sign-in required"})).toBeVisible();
  expect(recorded).toEqual([{url:"https://native.example.test/Terminal",method:"GET",origin:undefined,referer:undefined}]);
});

test("container details handoff preserves exact selected identity and uses native Docker menu",async({page})=>{
  const recorded=await fixture(page);
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  const dialog=page.getByRole("dialog",{name:"Docker details"});
  await expect(dialog.getByText(/Open native Docker and choose/)).toContainText("Exact_Container");
  await dialog.getByRole("button",{name:"Open native Docker for console"}).click();
  await expect(page.getByRole("heading",{name:"Native Unraid sign-in required"})).toBeVisible();
  expect(recorded).toEqual([{url:"https://native.example.test/Docker",method:"GET",origin:undefined,referer:undefined}]);
});

test("expired auth, redirected login and a changed active server cannot launch native terminal",async({page})=>{
  let loggedOut=false, changed=false;
  const recorded=await fixture(page,{logout:()=>loggedOut,changedServer:()=>changed});
  await page.getByRole("button",{name:"Terminal",exact:true}).click();
  const button=page.getByRole("button",{name:"Open native host terminal"});
  await expect(button).toBeEnabled();
  loggedOut=true;
  await button.click();
  await expect(page.getByRole("alert")).toContainText("Could not verify");
  expect(recorded).toEqual([]);
  loggedOut=false;changed=true;
  await button.click();
  await expect(page.getByRole("alert")).toContainText("Could not verify");
  expect(recorded).toEqual([]);
});

test("login redirect or invalid configured origin cannot launch handoff",async({page})=>{
  const recorded=await fixture(page,{redirect:true});
  await page.getByRole("button",{name:"Terminal",exact:true}).click();
  await page.getByRole("button",{name:"Open native host terminal"}).click();
  await expect(page.getByRole("alert")).toContainText("Could not verify");
  expect(recorded).toEqual([]);
  await page.unrouteAll();
  await fixture(page,{baseUrl:"http://native.example.test"});
  await page.getByRole("button",{name:"Terminal",exact:true}).click();
  await expect(page.getByRole("button",{name:"Open native host terminal"})).toBeDisabled();
  await expect(page.getByText(/separate HTTPS address/)).toBeVisible();
});

test("read-only, invalid or stopped container and changed identity never open console",async({page})=>{
  await fixture(page,{write:false});
  await page.getByRole("button",{name:"Terminal",exact:true}).click();
  await expect(page.getByRole("button",{name:"Open native host terminal"})).toBeDisabled();
  for (const config of [{status:"stopped" as const},{name:"Not/a;command"}]) {
    await page.unrouteAll();
    await fixture(page,config);
    await page.getByRole("button",{name:"Docker",exact:true}).click();
    await page.getByRole("button",{name:"Open info for "+(config.name??"Exact_Container")}).click();
    await expect(page.getByRole("button",{name:"Open native Docker for console"})).toBeDisabled();
  }
  await page.unrouteAll();
  const recorded=await fixture(page,{changedContainer:()=>true});
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  await page.getByRole("button",{name:"Open native Docker for console"}).click();
  await expect(page.getByRole("alert")).toContainText("Could not verify");
  expect(recorded).toEqual([]);
});

test("unsafe base URLs are refused: credential-bearing, malformed and backend-only",async({page})=>{
  for (const baseUrl of ["https://user:password@native.example.test","https://127.0.0.1","https://localhost","javascript:alert(1)","https://native.example.test/path?token=bogus", "https://[::1]"]) {
    await page.unrouteAll();
    await fixture(page,{baseUrl});
    await page.getByRole("button",{name:"Terminal",exact:true}).click();
    await expect(page.getByRole("button",{name:"Open native host terminal"})).toBeDisabled();
  }
});
