import { expect, test, type Page } from "@playwright/test";
import {dashboardSnapshot} from "./overview-fixture";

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
  allTabs?:boolean;
  serverName?:string;
  multipleServers?:boolean;
  initialPath?:string;
  terminalStatusGate?:Promise<void>;
};
async function fixture(page: Page, config: Setup = {}) {
  const baseUrl = config.baseUrl ?? "http://internal.example.test:8000";
  const recorded: string[] = [];
  const routes=config.allTabs?page.context():page;
  const row = { id:"a".repeat(64), name:config.name ?? "Exact_Container", status:config.status ?? "running",
    stateLabel:"RUNNING", image:"example/demo:stable", iconUrl:"", network:"bridge", endpoint:"https://untrusted.example.test",
    ports:"-",createdAt:"-",autoStart:true };
  const server = { id:"demo",name:config.serverName??"Demo", baseUrl, accentColor:"orange", trustSelfSigned:false, createdAt:"-" };
  await routes.route("**/api/**", async route => {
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
    if(url.pathname.endsWith("/logs")){
      expect(route.request().headers()["x-unraid-server-id"]).toBe(server.id);
      recorded.push("logs:"+url.pathname);
      await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({containerId:row.id,lines:[{timestamp:"2026-01-01T00:00:00Z",message:"fixture log <script>literal text</script>"}]})}); return;
    }
    const payloads:Record<string,unknown> = {
      "/api/servers/status": {configured:true,...server, id:check && config.changedServer?.() ? "other" : server.id, scopes:config.write===false?["read:docker"]:["docker:update_any"], canWrite:config.write!==false },
      "/api/servers": {activeServerId:server.id,servers:config.multipleServers?[server,{...server,id:"other",name:"Other fixture server",baseUrl:"http://other.invalid"}]:[server]},
      "/api/settings/app": {themeMode:"dark",accentColor:"orange"},
      "/api/overview": dashboardSnapshot({ cpuPercent:0,memoryPercent:0,parity:{status:"unknown"},lastParityCheck:{},ups:{devices:[]},unreadNotifications:{total:0},notifications:[],accessUrls:[] }),
      "/api/array":{devices:[]}, "/api/shares":{shares:[]}, "/api/vms":{vms:[]},
      "/api/docker":{summary:{running:1,stopped:0},containers:[check && config.changedContainer?.()?{...row,name:"Replacement"}:row],organizer:null,serverId:server.id},
    };
    await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(payloads[url.pathname]??{})});
  });
  let sshConfigured=config.initialSshConfigured!==false;
  let hostEnabled=sshConfigured;
  let savedSettings={configured:true,host:"internal.example.test",port:22,username:"owner",fingerprint:"SHA256:fixture",allowHost:true};
  await routes.route("**/terminal-api/status?*",async route=>{
    if(config.terminalStatusGate)await config.terminalStatusGate;
    await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({host:hostEnabled,container:sshConfigured})});
  });
  await routes.route("**/terminal-api/settings?*",async route=>{
    const method=route.request().method();
    if(method==="PUT"){
      const {privateKey,...settings}=route.request().postDataJSON();
      expect(privateKey).toBe("fixture-secret-key");
      savedSettings={configured:true,...settings};
      sshConfigured=true;hostEnabled=settings.allowHost;
    }else if(method==="DELETE"){sshConfigured=false;hostEnabled=false;}
    await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(sshConfigured?savedSettings:{configured:false})});
  });
  await routes.routeWebSocket("**/terminal-api/ws?*",ws=>{
    recorded.push(ws.url());
    ws.send(JSON.stringify({type:"ready"}));
    ws.send(Buffer.from("fixture prompt> "));
    ws.onMessage(data=>{
      if(typeof data!=="string") {recorded.push("input:"+Buffer.from(data).toString());ws.send(data);}
    });
    ws.onClose(()=>recorded.push("closed"));
  });
  await routes.route("https://auth.example.test/**",route=>route.abort());
  await page.goto(config.initialPath??"/");
  await expect(page.getByRole("link",{name:"Docker",exact:true})).toBeVisible();
  return recorded;
}

test("host opens an in-app terminal even when the API uses internal HTTP",async({page})=>{
  await page.setViewportSize({width:320,height:700});
  const recorded=await fixture(page);
  await page.getByRole("link",{name:"Terminal",exact:true}).click();
  const terminal=page.getByLabel("Interactive terminal");
  await expect(terminal).toBeVisible();
  await expect(page.getByRole("button",{name:"Open shell"})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Disconnect"})).toHaveCount(0);
  await expect(page.locator(".header")).toHaveCount(0);
  await expect(page.getByRole("group",{name:"Touch terminal keys"})).toBeHidden();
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
  expect(new URL(page.url()).pathname).toBe("/terminal");
  await page.getByRole("link",{name:"Dash",exact:true}).click();
  await expect.poll(()=>recorded.includes("closed")).toBe(true);
  await expect(terminal).toHaveCount(0);
  await page.getByRole("link",{name:"Terminal",exact:true}).click();
  await expect(terminal).toBeVisible();
  await expect.poll(()=>recorded.filter(x=>x.includes("/terminal-api/ws?")).length).toBe(2);
  await page.setViewportSize({width:700,height:320});
  // The app updates its viewport height in the asynchronous visualViewport
  // resize event. Wait for that actual update, then measure both elements
  // together so the assertions cannot compare two different orientations.
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.style.getPropertyValue("--terminal-viewport-height")
  )).toBe("320px");
  const {wide, wideFooter} = await page.evaluate(() => {
    const rect = (selector: string) => {
      const {x, y, width, height} = document.querySelector(selector)!.getBoundingClientRect();
      return {x, y, width, height};
    };
    return {wide:rect(".direct-terminal-screen"),wideFooter:rect(".tabbar")};
  });
  expect(wide.width).toBeGreaterThanOrEqual(698);
  expect(wide.height).toBeGreaterThan(190);
  expect(wide.y+wide.height).toBeLessThanOrEqual(wideFooter.y);
  expect(wideFooter.y+wideFooter.height).toBeLessThanOrEqual(320);
  await page.getByRole("link",{name:"Dash",exact:true}).click();
  await expect.poll(()=>recorded.filter(x=>x==="closed").length).toBe(2);
});

test("desktop uses one compact top ribbon on Dashboard and Terminal, preserving the shell across responsive layout changes",async({page})=>{
  await page.setViewportSize({width:1280,height:800});
  const recorded=await fixture(page);
  const ribbon=page.locator(".desktop-ribbon");
  const terminal=page.getByLabel("Interactive terminal");
  const layout=async()=>page.evaluate(()=>{
    const box=(selector:string)=>{
      const {x,y,width,height}=document.querySelector(selector)!.getBoundingClientRect();
      return{x,y,width,height,right:x+width,bottom:y+height};
    };
    return {ribbon:box(".desktop-ribbon"),nav:box(".desktop-ribbon .tabbar"),name:box(".ribbon-server-name"),cog:box(".desktop-ribbon .circle-button")};
  });
  await expect(ribbon).toHaveCount(1);
  await expect(page.locator(".header")).toHaveCount(1);
  await expect(page.locator(".tabbar")).toHaveCount(1);
  await expect(ribbon.getByRole("heading",{name:"Demo",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Settings",exact:true})).toHaveCount(1);
  const dash=await layout();
  expect(dash.ribbon.y).toBeLessThan(20);
  expect(dash.ribbon.height).toBeLessThan(60);
  expect(dash.nav.right).toBeLessThanOrEqual(dash.name.x);
  expect(dash.name.right).toBeLessThan(dash.cog.x);
  expect(dash.cog.right).toBeGreaterThan(1200);

  await ribbon.getByRole("link",{name:"Terminal",exact:true}).click();
  await expect(terminal).toBeVisible();
  await expect.poll(()=>recorded.filter(x=>x.includes("/terminal-api/ws?")).length).toBe(1);
  await expect(ribbon.getByRole("heading",{name:"Demo",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Settings",exact:true})).toHaveCount(1);
  await expect(page.locator(".tabbar")).toHaveCount(1);
  await expect(page.getByRole("group",{name:"Touch terminal keys"})).toBeHidden();
  const shell=await terminal.boundingBox(), top=await layout();
  expect(top.ribbon.y).toBeCloseTo(dash.ribbon.y,0);
  expect(top.ribbon.height).toBeCloseTo(dash.ribbon.height,0);
  expect(shell!.y).toBeGreaterThanOrEqual(top.ribbon.bottom);
  expect(shell!.height).toBeGreaterThan(700);
  expect(shell!.y+shell!.height).toBeGreaterThan(780);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.documentElement.scrollHeight<=innerHeight)).toBe(true);

  // The desktop cog opens normal Settings without remounting the current shell.
  await ribbon.getByRole("button",{name:"Settings",exact:true}).click();
  await expect(page.getByRole("dialog",{name:"Settings"})).toBeVisible();
  await page.getByRole("button",{name:"Close settings dialog"}).click();
  await expect.poll(()=>recorded.filter(x=>x.includes("/terminal-api/ws?")).length).toBe(1);
  expect(recorded).not.toContain("closed");
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("desktop");
  await expect.poll(()=>recorded.filter(x=>x.startsWith("input:")).map(x=>x.slice(6)).join("")).toContain("desktop");

  // Resize the same active tab through the existing mobile/desktop breakpoint.
  await page.setViewportSize({width:700,height:500});
  await expect(page.locator(".header")).toHaveCount(0);
  await expect(terminal).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.style.getPropertyValue("--terminal-viewport-height"))).toBe("500px");
  const narrow=await terminal.boundingBox(), footer=await page.locator(".tabbar").boundingBox();
  expect(narrow!.y+narrow!.height).toBeLessThanOrEqual(footer!.y);
  await page.setViewportSize({width:1280,height:800});
  await expect(ribbon).toBeVisible();
  await expect(terminal).toBeVisible();
  expect(recorded.filter(x=>x.includes("/terminal-api/ws?"))).toHaveLength(1);
  expect(recorded).not.toContain("closed");
  await ribbon.getByRole("link",{name:"Dash",exact:true}).click();
  await expect.poll(()=>recorded.filter(x=>x==="closed").length).toBe(1);
  await expect(terminal).toHaveCount(0);
});

test("desktop ribbon retains multi-server switcher and status without duplicate host name or settings",async({page})=>{
  await page.setViewportSize({width:940,height:760});
  const name="A very long and descriptive fixture server name";
  await fixture(page,{serverName:name,multipleServers:true});
  const ribbon=page.locator(".desktop-ribbon");
  const selector=ribbon.getByRole("button",{name});
  await expect(selector).toBeVisible();
  await expect(page.getByRole("button",{name:"Settings",exact:true})).toHaveCount(1);
  await expect(ribbon.locator(".header-status")).toBeVisible();
  await expect(ribbon.locator(".server-switcher-label")).toHaveCount(1);
  await expect(ribbon.locator(".header-title-stack")).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await selector.click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await expect(page.getByRole("option",{name:"Other fixture server"})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await ribbon.getByRole("link",{name:"Terminal",exact:true}).click();
  await expect(page.getByLabel("Interactive terminal")).toBeVisible();
  await expect(selector).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test("container console is scoped to exact immutable selected ID and closes on exit",async({page})=>{
  const recorded=await fixture(page);
  await page.getByRole("link",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  const dialog=page.getByRole("dialog",{name:"Docker details"});
  await expect(dialog.getByText("Container console",{exact:true})).toBeVisible();
  await dialog.getByRole("link",{name:"sh",exact:true}).click();
  await expect(dialog.getByRole("button",{name:"Disconnect"})).toBeVisible();
  expect(recorded[0]).toContain("target=container&id="+"a".repeat(64)+"&shell=sh");
  await dialog.getByRole("button",{name:"Close docker details dialog"}).click();
  await expect.poll(()=>recorded.includes("closed")).toBe(true);
});

test("expired auth or changed server prevents shell opening",async({page})=>{
  let loggedOut=false,changed=false;
  const recorded=await fixture(page,{logout:()=>loggedOut,changedServer:()=>changed});
  loggedOut=true;
  await page.getByRole("link",{name:"Terminal",exact:true}).click();
  await expect(page.getByRole("alert")).toContainText("Cannot open terminal");
  await page.getByRole("link",{name:"Dash",exact:true}).click();
  loggedOut=false;changed=true;
  await page.getByRole("link",{name:"Terminal",exact:true}).click();
  await expect(page.getByRole("alert")).toContainText("Cannot open terminal");
  expect(recorded).toEqual([]);
});

test("read-only and stopped containers are not offered; changed identities never open",async({page})=>{
  await fixture(page,{write:false});
  await page.getByRole("link",{name:"Terminal",exact:true}).click();
  await expect(page.getByText("Unavailable while offline or read-only.")).toBeVisible();
  await expect(page.getByLabel("Interactive terminal")).toHaveCount(0);
  await page.unrouteAll();
  await fixture(page,{status:"stopped"});
  await page.getByRole("link",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  await expect(page.getByRole("button",{name:"sh",exact:true})).toBeDisabled();
  await page.unrouteAll();
  const recorded=await fixture(page,{changedContainer:()=>true});
  await page.getByRole("link",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  await page.getByRole("link",{name:"sh",exact:true}).click();
  await expect(page.getByRole("alert")).toContainText("Cannot open terminal");
  expect(recorded).toEqual([]);
});

test("terminal controls appear only after settings save; saved key is write-only and removal hides controls",async({page})=>{
  await fixture(page,{initialSshConfigured:false});
  await expect(page.getByRole("link",{name:"Terminal",exact:true})).toHaveCount(0);
  await page.getByRole("link",{name:"Docker",exact:true}).click();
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
  await expect(page.getByRole("link",{name:"Terminal",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  await expect(page.getByRole("link",{name:"sh",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Close docker details dialog"}).click();
  await page.getByRole("button",{name:/settings/i}).click();
  await page.getByText("SSH terminal settings",{exact:true}).click();
  await expect(page.getByRole("button",{name:"Remove SSH key"})).toBeVisible();
  await expect(page.getByLabel("Dedicated SSH private key")).toHaveValue("");
  await page.getByRole("button",{name:"Remove SSH key"}).click();
  await expect(page.getByText(/SSH key removed/)).toBeVisible();
  await page.getByRole("button",{name:"Close settings dialog"}).click();
  await expect(page.getByRole("link",{name:"Terminal",exact:true})).toHaveCount(0);
});


test.describe("touch terminal",()=>{
  test.use({hasTouch:true,isMobile:true,viewport:{width:360,height:740}});
  test("a wide touchscreen keeps the immersive terminal footer and extra keys",async({page})=>{
    await page.setViewportSize({width:1280,height:800});
    await fixture(page);
    await page.getByRole("link",{name:"Terminal",exact:true}).tap();
    await expect(page.getByLabel("Interactive terminal")).toBeVisible();
    await expect(page.locator(".header")).toHaveCount(0);
    await expect(page.getByRole("group",{name:"Touch terminal keys"})).toBeVisible();
    const terminal=await page.getByLabel("Interactive terminal").boundingBox();
    const keys=await page.getByRole("group",{name:"Touch terminal keys"}).boundingBox();
    const footer=await page.locator(".tabbar").boundingBox();
    expect(terminal!.height).toBeGreaterThan(650);
    expect(terminal!.y+terminal!.height).toBeLessThanOrEqual(keys!.y);
    expect(keys!.y+keys!.height).toBeLessThanOrEqual(footer!.y);
  });
  test("raw input ignores spelling replacements; key bar preserves terminal focus and sends exact bytes",async({page})=>{
    const recorded=await fixture(page);
    await page.getByRole("link",{name:"Terminal",exact:true}).tap();
    const keys=page.getByRole("group",{name:"Touch terminal keys"});
    const textarea=page.locator(".xterm-helper-textarea");
    await expect(keys).toBeVisible();
    await expect(textarea).toHaveAttribute("autocorrect","off");
    await expect(textarea).toHaveAttribute("autocapitalize","none");
    await expect(textarea).toHaveAttribute("autocomplete","off");
    await expect(textarea).toHaveAttribute("spellcheck","false");
    await textarea.focus();
    await page.keyboard.type("cd");
    const wire=()=>recorded.filter(x=>x.startsWith("input:")).map(x=>x.slice(6)).join("");
    await expect.poll(wire).toBe("cd");
    const result=await textarea.evaluate((el:HTMLTextAreaElement)=>{
      el.value="cd";
      const replacement=new InputEvent("beforeinput",{inputType:"insertReplacementText",data:"CD",bubbles:true,cancelable:true});
      const prevented=!el.dispatchEvent(replacement);
      // Simulate an IME keydown and a noncancelable native replacement. The
      // value must be restored before xterm's deferred keyCode=229 diff runs.
      el.dispatchEvent(new KeyboardEvent("keydown",{key:"Unidentified",keyCode:229,bubbles:true}));
      el.dispatchEvent(new InputEvent("beforeinput",{inputType:"insertReplacementText",data:"CD",bubbles:true,cancelable:false}));
      el.value="CD";
      el.dispatchEvent(new InputEvent("input",{inputType:"insertReplacementText",data:"CD",bubbles:true}));
      return {prevented,restored:el.value};
    });
    expect(result).toEqual({prevented:true,restored:"cd"});
    await page.waitForTimeout(100);
    expect(wire()).toBe("cd");
    await keys.getByRole("button",{name:"Ctrl",exact:true}).tap();
    await expect(keys.getByRole("button",{name:"Ctrl",exact:true})).toHaveAttribute("aria-pressed","true");
    await expect(textarea).toBeFocused();
    await page.keyboard.type("a");
    await expect.poll(wire).toBe("cd\x01");
    await expect(keys.getByRole("button",{name:"Ctrl",exact:true})).toHaveAttribute("aria-pressed","false");
    await keys.getByRole("button",{name:"Tab",exact:true}).tap();
    await keys.getByRole("button",{name:"Arrow Up",exact:true}).tap();
    await keys.getByRole("button",{name:"Esc",exact:true}).tap();
    await keys.getByRole("button",{name:"Alt",exact:true}).tap();
    await page.keyboard.type("x");
    await expect.poll(wire).toBe("cd\x01\t\x1b[A\x1b\x1bx");
    await expect(textarea).toBeFocused();
    const terminal=page.getByLabel("Interactive terminal");
    const box=await terminal.boundingBox(), bar=await keys.boundingBox(), footer=await page.locator(".tabbar").boundingBox();
    expect(box!.y+box!.height).toBeLessThanOrEqual(bar!.y);
    expect(bar!.y+bar!.height).toBeLessThanOrEqual(footer!.y);
    await page.setViewportSize({width:360,height:450});
    await expect.poll(async()=> (await page.locator(".tabbar").boundingBox())!.y + (await page.locator(".tabbar").boundingBox())!.height).toBeLessThanOrEqual(450);
  });
});


test("install manifest loads the existing auth cookie and provides standalone raster icons",async({page,context,baseURL})=>{
  await context.addCookies([{name:"fixture-session",value:"authenticated",url:baseURL!}]);
  const manifestRequests:string[]=[];
  await page.route("**/manifest.webmanifest",async route=>{
    const headers=await route.request().allHeaders();
    manifestRequests.push(headers.cookie??"");
    if (!headers.cookie?.includes("fixture-session=authenticated")) {
      await route.fulfill({status:401,body:"Authentication required"});
    } else await route.continue();
  });
  await fixture(page);
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("crossorigin","use-credentials");
  const client=await context.newCDPSession(page);
  const {data,errors}=await client.send("Page.getAppManifest");
  expect(errors.filter((error:{critical:boolean})=>error.critical)).toEqual([]);
  expect(manifestRequests.some(cookie=>cookie.includes("fixture-session=authenticated"))).toBe(true);
  const manifest=JSON.parse(data!);
  expect(manifest).toMatchObject({id:"/",scope:"/",start_url:"/",display:"standalone"});
  for (const n of [192,512]) {
    const icon=manifest.icons.find((item:{sizes:string;type:string})=>item.sizes===`${n}x${n}`&&item.type==="image/png");
    expect(icon).toBeTruthy();
    const dimensions=await page.evaluate(async(src:string)=>{
      const image=new Image(); image.src=src; await image.decode(); return [image.naturalWidth,image.naturalHeight];
    },icon.src);
    expect(dimensions).toEqual([n,n]);
  }
});

test("shell links open inline normally, split into a separate session on middle-click, and pop out closes inline",async({page,context})=>{
  const recorded=await fixture(page,{allTabs:true});
  const opens=()=>recorded.filter(r=>r.includes("/terminal-api/ws?")).length;
  // The screen is mounted before the lazy emulator imports and WebSocket
  // handshake finish. Wait for the ready state before closing a real session.
  const ready=async(target:Page,count:number)=>{
    await expect(target.getByRole("button",{name:"Disconnect",exact:true})).toBeVisible();
    await expect.poll(opens).toBe(count);
  };
  await page.getByRole("link",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  const sh=page.getByRole("link",{name:"sh",exact:true}), bash=page.getByRole("link",{name:"bash",exact:true});
  await expect(sh).toBeVisible();await expect(bash).toBeVisible();
  if(process.env.CONTAINER_TOOL_SCREENSHOT_DIR)await page.screenshot({path:process.env.CONTAINER_TOOL_SCREENSHOT_DIR+"/console-buttons.png"});
  const newPage=context.waitForEvent("page");
  await bash.click({button:"middle"});
  const popup=await newPage;
  await expect(popup.getByLabel("Interactive terminal")).toBeVisible();
  await ready(popup,1);
  await expect.poll(()=>recorded.filter(r=>r.includes("shell=bash")).length).toBe(1);
  await expect(page.getByLabel("Interactive terminal")).toHaveCount(0);
  await popup.close();
  await expect.poll(()=>recorded.filter(r=>r==="closed").length).toBe(1);
  await sh.click();
  await expect(page.getByLabel("Interactive terminal")).toBeVisible();
  await ready(page,2);
  const popped=context.waitForEvent("page");
  await page.getByRole("link",{name:"Pop out",exact:true}).click();
  const pop=await popped;
  await expect(pop.getByLabel("Interactive terminal")).toBeVisible();
  await ready(pop,3);
  await expect(page.getByLabel("Interactive terminal")).toHaveCount(0);
  await expect.poll(()=>recorded.filter(r=>r==="closed").length).toBe(2);
  await pop.close();
  await expect.poll(()=>recorded.filter(r=>r==="closed").length).toBe(3);
});

test("logs are live, literal, request-scoped, and close or pop out",async({page,context})=>{
  const recorded=await fixture(page,{allTabs:true,write:false});
  await page.getByRole("link",{name:"Docker",exact:true}).click();
  await page.getByRole("button",{name:"Open info for Exact_Container"}).click();
  await expect(page.getByLabel("Container log output")).toHaveCount(0);
  await expect.poll(()=>recorded.filter(r=>r.startsWith("logs:")).length).toBe(0);
  await page.getByRole("link",{name:"View logs"}).click();
  await expect(page.getByLabel("Container log output")).toContainText("fixture log <script>literal text</script>");
  await expect(page.getByLabel("Container log output").locator("script")).toHaveCount(0);
  const newPage=context.waitForEvent("page");
  await page.getByRole("link",{name:"Pop out logs"}).click();
  const popup=await newPage;
  await expect(popup.getByLabel("Container log output")).toContainText("fixture log");
  if(process.env.CONTAINER_TOOL_SCREENSHOT_DIR)await popup.screenshot({path:process.env.CONTAINER_TOOL_SCREENSHOT_DIR+"/logs-popout.png"});
  await expect(page.getByLabel("Container log output")).toHaveCount(0);
  await popup.close();
  const previous=recorded.filter(r=>r.startsWith("logs:")).length;
  await page.waitForTimeout(2300);
  expect(recorded.filter(r=>r.startsWith("logs:")).length).toBe(previous);
  const wrong=context.waitForEvent("page");
  await page.evaluate(()=>window.open("/container-tool?server=wrong&container="+ "a".repeat(64)+"&tool=logs","_blank"));
  const invalid=await wrong;
  await expect(invalid.getByRole("alert")).toContainText("Container or session unavailable");
  expect(recorded.filter(r=>r.startsWith("logs:")).length).toBe(previous);
  await invalid.close();
});

test("terminal deep link waits for authorization and disconnects on browser Back",async({page})=>{
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const recorded=await fixture(page,{initialPath:"/terminal",terminalStatusGate:gate});
  await expect(page).toHaveURL(/\/terminal$/);
  await expect(page.getByText("Waiting for terminal authorization.")).toBeVisible();
  expect(recorded).toEqual([]);
  release();
  await expect.poll(()=>recorded.filter(item=>item.includes("target=host")).length).toBe(1);
  await expect(page.getByRole("link",{name:"Terminal",exact:true})).toHaveAttribute("aria-current","page");
  await page.getByRole("link",{name:"Docker",exact:true}).click();
  await expect.poll(()=>recorded.filter(item=>item==="closed").length).toBe(1);
  await page.goBack();
  await expect(page).toHaveURL(/\/terminal$/);
  await expect.poll(()=>recorded.filter(item=>item.includes("target=host")).length).toBe(2);
  await page.goForward();
  await expect(page).toHaveURL(/\/docker$/);
  await expect.poll(()=>recorded.filter(item=>item==="closed").length).toBe(2);
  await page.goBack();
  await expect.poll(()=>recorded.filter(item=>item.includes("target=host")).length).toBe(3);
  await page.reload();
  await expect(page).toHaveURL(/\/terminal$/);
  await expect.poll(()=>recorded.filter(item=>item.includes("target=host")).length).toBe(4);
});
test("unconfigured terminal route is not redirected and never opens a socket",async({page})=>{
  const recorded=await fixture(page,{initialPath:"/terminal",initialSshConfigured:false});
  await expect(page).toHaveURL(/\/terminal$/);
  await expect(page.getByText("Host terminal is not configured or allowed for this server.")).toBeVisible();
  await expect(page.getByRole("link",{name:"Terminal",exact:true})).toHaveCount(0);
  expect(recorded).toEqual([]);
});
