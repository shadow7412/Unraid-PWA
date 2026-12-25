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
  initialSshConfigured?: boolean;
};
async function fixture(page: Page, config: Setup = {}) {
  const baseUrl = config.baseUrl ?? "http://internal.example.test:8000";
  const recorded: string[] = [];
  const row = { id:"a".repeat(64), name:config.name ?? "Exact_Container", status:config.status ?? "running",
    stateLabel:"RUNNING", image:"example/demo:stable", iconUrl:"", network:"bridge", endpoint:"https://untrusted.example.test",
    ports:"-",createdAt:"-",autoStart:true };
  const server = { id:"demo",name:"Demo", baseUrl, accentColor:"orange", trustSelfSigned:false, createdAt:"-" };
  await page.route("**/api/**", async route => {
    const url=new URL(route.request().url());
    const check = url.searchParams.has("terminalCheck");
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
  let sshConfigured=config.initialSshConfigured!==false;
  let hostEnabled=sshConfigured;
  let savedSettings={configured:true,host:"internal.example.test",port:22,username:"owner",fingerprint:"SHA256:fixture",allowHost:true};
  await page.route("**/terminal-api/status?*",route=>route.fulfill({
    status:200,contentType:"application/json",body:JSON.stringify({host:hostEnabled,container:sshConfigured}),
  }));
  await page.route("**/terminal-api/settings?*",async route=>{
    const method=route.request().method();
    if(method==="PUT"){
      const {privateKey,...settings}=route.request().postDataJSON();
      expect(privateKey).toBe("fixture-secret-key");
      savedSettings={configured:true,...settings};
      sshConfigured=true;hostEnabled=settings.allowHost;
    }else if(method==="DELETE"){sshConfigured=false;hostEnabled=false;}
    await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(sshConfigured?savedSettings:{configured:false})});
  });
  await page.routeWebSocket("**/terminal-api/ws?*",ws=>{
    recorded.push(ws.url());
    ws.send(JSON.stringify({type:"ready"}));
    ws.send(Buffer.from("fixture prompt> "));
    ws.onMessage(data=>{
      if(typeof data!=="string") {recorded.push("input:"+Buffer.from(data).toString());ws.send(data);}
    });
    ws.onClose(()=>recorded.push("closed"));
  });
  await page.route("https://auth.example.test/**",route=>route.abort());
  await page.goto("/");
  await expect(page.getByRole("button",{name:"Docker",exact:true})).toBeVisible();
  return recorded;
}

test("host opens an in-app terminal even when the API uses internal HTTP",async({page})=>{
  await page.setViewportSize({width:320,height:700});
  const recorded=await fixture(page);
  await page.getByRole("button",{name:"Terminal",exact:true}).click();
  const terminal=page.getByLabel("Interactive terminal");
  await expect(terminal).toBeVisible();
  await expect(page.getByRole("button",{name:"Open shell"})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Disconnect"})).toHaveCount(0);
  await expect(page.locator(".header")).toHaveCount(0);
  const box=await terminal.boundingBox(), footer=await page.locator(".tabbar").boundingBox();
  expect(box).not.toBeNull();expect(footer).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(318);
  expect(box!.height).toBeGreaterThan(550);
  expect(box!.y+box!.height).toBeLessThanOrEqual(footer!.y);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(recorded[0]).toContain("/terminal-api/ws?server=demo&target=host");
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("hello");
  await expect.poll(()=>recorded.filter(x=>x.startsWith("input:")).map(x=>x.slice(6)).join("")).toContain("hello");
  expect(new URL(page.url()).pathname).toBe("/");
  await page.getByRole("button",{name:"Dash",exact:true}).click();
  await expect.poll(()=>recorded.includes("closed")).toBe(true);
  await expect(terminal).toHaveCount(0);
  await page.getByRole("button",{name:"Terminal",exact:true}).click();
  await expect(terminal).toBeVisible();
  await expect.poll(()=>recorded.filter(x=>x.includes("/terminal-api/ws?")).length).toBe(2);
  await page.setViewportSize({width:700,height:320});
  const wide=await terminal.boundingBox(), wideFooter=await page.locator(".tabbar").boundingBox();
  expect(wide!.width).toBeGreaterThanOrEqual(698);
  expect(wide!.height).toBeGreaterThan(190);
  expect(wide!.y+wide!.height).toBeLessThanOrEqual(wideFooter!.y);
  await page.getByRole("button",{name:"Dash",exact:true}).click();
  await expect.poll(()=>recorded.filter(x=>x==="closed").length).toBe(2);
});

test("container console is scoped to exact immutable selected ID and closes on exit",async({page})=>{
  const recorded=await fixture(page);
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  const dialog=page.getByRole("dialog",{name:"Docker details"});
  await expect(dialog.getByText(/Run an interactive shell inside/)).toContainText("Exact_Container");
  await dialog.getByRole("button",{name:"Open console"}).click();
  await expect(dialog.getByRole("button",{name:"Disconnect"})).toBeVisible();
  expect(recorded[0]).toContain("target=container&id="+"a".repeat(64)+"&shell=sh");
  await dialog.getByRole("button",{name:"Close docker details dialog"}).click();
  await expect.poll(()=>recorded.includes("closed")).toBe(true);
});

test("expired auth or changed server prevents shell opening",async({page})=>{
  let loggedOut=false,changed=false;
  const recorded=await fixture(page,{logout:()=>loggedOut,changedServer:()=>changed});
  loggedOut=true;
  await page.getByRole("button",{name:"Terminal",exact:true}).click();
  await expect(page.getByRole("alert")).toContainText("Cannot open terminal");
  await page.getByRole("button",{name:"Dash",exact:true}).click();
  loggedOut=false;changed=true;
  await page.getByRole("button",{name:"Terminal",exact:true}).click();
  await expect(page.getByRole("alert")).toContainText("Cannot open terminal");
  expect(recorded).toEqual([]);
});

test("read-only and stopped containers are not offered; changed identities never open",async({page})=>{
  await fixture(page,{write:false});
  await page.getByRole("button",{name:"Terminal",exact:true}).click();
  await expect(page.getByText("Unavailable while offline or read-only.")).toBeVisible();
  await expect(page.getByLabel("Interactive terminal")).toHaveCount(0);
  await page.unrouteAll();
  await fixture(page,{status:"stopped"});
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  await expect(page.getByRole("button",{name:"Open console"})).toBeDisabled();
  await page.unrouteAll();
  const recorded=await fixture(page,{changedContainer:()=>true});
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  await page.getByRole("button",{name:"Open console"}).click();
  await expect(page.getByRole("alert")).toContainText("Cannot open terminal");
  expect(recorded).toEqual([]);
});

test("terminal controls appear only after settings save; saved key is write-only and removal hides controls",async({page})=>{
  await fixture(page,{initialSshConfigured:false});
  await expect(page.getByRole("button",{name:"Terminal",exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  await expect(page.getByText("Container console",{exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"Close docker details dialog"}).click();
  await page.getByRole("button",{name:/settings/i}).click();
  await page.getByText("SSH terminal settings",{exact:true}).click();
  await page.getByLabel("SSH username").fill("owner");
  await page.getByLabel("SSH host fingerprint").fill("SHA256:fixture");
  await page.getByLabel("Dedicated SSH private key").fill("fixture-secret-key");
  await page.getByRole("button",{name:"Save SSH settings"}).click();
  await expect(page.getByText("SSH terminal settings saved.")).toBeVisible();
  await expect(page.getByLabel("Dedicated SSH private key")).toHaveValue("");
  await page.getByRole("button",{name:"Close settings dialog"}).click();
  await expect(page.getByRole("button",{name:"Terminal",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  await expect(page.getByRole("button",{name:"Open console"})).toBeVisible();
  await page.getByRole("button",{name:"Close docker details dialog"}).click();
  await page.getByRole("button",{name:/settings/i}).click();
  await page.getByText("SSH terminal settings",{exact:true}).click();
  await expect(page.getByRole("button",{name:"Remove SSH key"})).toBeVisible();
  await expect(page.getByLabel("Dedicated SSH private key")).toHaveValue("");
  await page.getByRole("button",{name:"Remove SSH key"}).click();
  await expect(page.getByText(/SSH key removed/)).toBeVisible();
  await page.getByRole("button",{name:"Close settings dialog"}).click();
  await expect(page.getByRole("button",{name:"Terminal",exact:true})).toHaveCount(0);
});
