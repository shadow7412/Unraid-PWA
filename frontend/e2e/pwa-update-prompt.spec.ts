import {expect,test,type BrowserContext,type Page} from "@playwright/test";
import {execFileSync} from "node:child_process";
import http from "node:http";
import {mkdtempSync,existsSync,readFileSync,rmSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {PAGE_PATHS} from "../src/lib/pageRoutes";

const revisionA="a".repeat(40);
const revisionB="b".repeat(40);
let temp:string;
let distA:string;
let distB:string;

test.beforeAll(()=>{
  test.setTimeout(120_000);
  temp=mkdtempSync(path.join(os.tmpdir(),"pwa-update-fixture-"));
  const build=(revision:string,name:string)=>{
    const out=path.join(temp,name);
    // Use the real Vite build and Workbox generator, not mocked service worker
    // lifecycle callbacks. Unique temp paths avoid competing esbuild executables.
    execFileSync(process.execPath,["../scripts/with-esbuild-binary.mjs",".",process.execPath,"node_modules/vite/bin/vite.js","build","--outDir",out,"--emptyOutDir"],{
      env:{...process.env,TMPDIR:temp,VITE_BUILD_REVISION:revision},stdio:"pipe",
    });
    return out;
  };
  distA=build(revisionA,"a");
  distB=build(revisionB,"b");
});
test.afterAll(()=>{if(temp)rmSync(temp,{recursive:true,force:true});});

const profile={id:"fixture",name:"Fixture host",baseUrl:"http://fixture.test",accentColor:"#ea580c",trustSelfSigned:false,createdAt:"-"};
const container={id:"c".repeat(64),name:"Fixture container",status:"running",stateLabel:"RUNNING",image:"fixture:main",iconUrl:"",network:"bridge",endpoint:"-",ports:"-",createdAt:"-",autoStart:true};
const payloads:Record<string,unknown>={
  "/api/servers/status":{configured:true,...profile,scopes:["docker:update_any"],canWrite:true},
  "/api/servers":{activeServerId:profile.id,servers:[profile]},
  "/api/settings/app":{themeMode:"dark",accentColor:"#ea580c"},
  "/api/overview":{overview:{serverName:profile.name,cpuPercent:31,availability:{cpu:true}},sections:{identity:{state:"ready",updatedAt:Date.now()},totals:{state:"ready",updatedAt:Date.now()}},refreshing:false},
  "/api/docker":{serverId:profile.id,summary:{running:1,stopped:0},containers:[container],organizer:null},
  "/api/array":{state:"STARTED",capacity:{used:"2 TB",free:"6 TB",total:"8 TB",usagePercent:25},devices:[],parity:{status:"completed",progress:100,errors:0,running:false}},
  "/api/array/bays":{serverId:profile.id,revision:null,layout:{columns:1,bays:[]}},
  "/api/array/bays/access":{canEdit:false},
  "/api/shares":{shares:[]},
  "/api/vms":{summary:{running:0,stopped:0,paused:0,other:0},vms:[]},
  "/terminal-api/status":{host:true,container:true},
  "/terminal-api/settings":{configured:false},
};

async function originFixture(context:BrowserContext,multipleServers=false){
  let selected=distA,offline=false,failInstall=false,ignoreActivation=false,reads=0,failedAssets=0;
  let terminalOpens=0,terminalCloses=0;
  const inputs:string[]=[];
  const server=http.createServer((req,res)=>{
    if(offline){req.socket.destroy();return;}
    const url=new URL(req.url??"/","http://fixture.test"),p=url.pathname;
    const send=(type:string,body:string|Buffer)=>{res.setHeader("content-type",type);res.setHeader("cache-control","no-store");res.end(body);};
    if(p.startsWith("/api/")||p.startsWith("/terminal-api/")){
      send("application/json",JSON.stringify(multipleServers&&p==="/api/servers"?{activeServerId:profile.id,servers:[profile,{...profile,id:"second",name:"A second synthetic server with a long name"}]}:payloads[p]??{}));return;
    }
    if(Object.values(PAGE_PATHS).includes(p)||p==="/container-tool"){
      reads++; // Workbox forwards navigations with Sec-Fetch-Dest: empty; precache uses /index.html.
      send("text/html",readFileSync(path.join(selected,"index.html")));return;
    }
    const f=path.join(selected,p);
    if(ignoreActivation&&selected===distB&&p==="/sw.js"){
      // This remains the actual generated worker. Intercept its first real
      // SKIP_WAITING message, persist a fixture marker across worker sleeps,
      // and honor the explicit retry; no mocked lifecycle or fake callbacks.
      const ignore=`
self.addEventListener("message", event=>{
  if(event.data?.type!=="SKIP_WAITING")return;
  event.stopImmediatePropagation();
  event.waitUntil((async()=>{
    const cache=await caches.open("fixture-activation");
    if(await cache.match("/ignored"))await self.skipWaiting();
    else await cache.put("/ignored",new Response("ignored"));
  })());
});
`;
      send("text/javascript",ignore+readFileSync(f,"utf8"));return;
    }
    // Block installation of a genuine new revision asset, not the incumbent
    // shell or browser update check script. The worker must go redundant.
    if(failInstall&&selected===distB&&p.startsWith("/assets/index-")&&p.endsWith(".js")&&existsSync(f)&&!existsSync(path.join(distA,p))){
      failedAssets++;res.statusCode=503;res.end("Fixture transient asset error");return;
    }
    const candidates=[f,path.join(selected===distA?distB:distA,p)];
    const file=candidates.find(existsSync);
    if(file){
      const type=p.endsWith(".html")?"text/html":p.endsWith(".js")?"text/javascript":p.endsWith(".css")?"text/css":p.endsWith(".png")?"image/png":"application/octet-stream";
      send(type,readFileSync(file));return;
    }
    res.statusCode=404;res.end();
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+(server.address() as import("node:net").AddressInfo).port;
  await context.routeWebSocket("**/terminal-api/ws?*",ws=>{
    terminalOpens++;ws.send(JSON.stringify({type:"ready"}));ws.send(Buffer.from("fixture prompt> "));
    ws.onMessage(data=>{if(typeof data!=="string"){inputs.push(Buffer.from(data).toString());ws.send(data);}});
    ws.onClose(()=>terminalCloses++);
  });
  return {
    origin,deploy:()=>{selected=distB;},offline:(value:boolean)=>{offline=value;},failInstall:(value:boolean)=>{failInstall=value;},ignoreActivation:()=>{ignoreActivation=true;},
    reads:()=>reads,failedAssets:()=>failedAssets,terminalOpens:()=>terminalOpens,terminalCloses:()=>terminalCloses,inputs,
    close:async()=>{await context.setOffline(false);for(const p of context.pages())await p.goto("about:blank").catch(()=>{});await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});},
  };
}

async function initial(page:Page,origin:string){
  await page.goto(origin);
  await expect(page.getByRole("heading",{name:profile.name})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller)).toBe(true);
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await expect(page.getByText(revisionA,{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Close settings dialog"}).click();
}
async function check(page:Page){
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
}
const update=(page:Page)=>page.getByRole("button",{name:"Update now",exact:true});
async function installed(page:Page,revision:string){
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await expect(page.getByText(revision,{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Close settings dialog"}).click();
}

test("real new worker waits for a visible Update now prompt, applies only once, and records installed build",async({page,context})=>{
  const f=await originFixture(context);
  try{
    await page.clock.install();
    await initial(page,f.origin);
    expect(f.reads()).toBe(1); // first control acquisition never reloads
    f.deploy();
    // A foreground app discovers a deploy even without navigation or focus.
    await page.clock.fastForward(60_000);
    await expect(update(page)).toBeVisible();
    await expect.poll(()=>page.evaluate(async()=>!!(await navigator.serviceWorker.getRegistration())?.waiting)).toBe(true);
    expect(f.reads()).toBe(1);
    await installed(page,revisionA);
    await update(page).click();
    await expect(page.getByRole("heading",{name:profile.name})).toBeVisible();
    await expect.poll(f.reads).toBe(2);
    await installed(page,revisionB);
    await expect(update(page)).toHaveCount(0);
    expect(f.reads()).toBe(2);
  }finally{await f.close();}
});

test("actual waiting worker presents the update beside Settings on normal headers at phone and desktop widths",async({page,context})=>{
  const f=await originFixture(context);
  try{
    await initial(page,f.origin);
    f.deploy();await check(page);
    await expect(update(page)).toBeVisible();
    for(const width of [320,940,1440]){
      await page.setViewportSize({width,height:850});
      for(const tab of ["Dash","Storage","Shares","Docker","VM"]){
        await page.getByRole("link",{name:tab,exact:true}).click();
        const header=page.locator("header.header");
        const button=header.getByRole("button",{name:"Update now",exact:true});
        const settings=header.getByRole("button",{name:"Settings",exact:true});
        await expect(button, `${width}px ${tab} header update`).toBeVisible();
        await expect(page.getByRole("button",{name:"Update now",exact:true}), `${width}px ${tab} update count`).toHaveCount(1);
        await expect(settings).toBeVisible();
        expect(await button.evaluate(el=>el.closest(".pwa-update-header")?.nextElementSibling?.getAttribute("aria-label")), `${width}px ${tab}`).toBe("Settings");
        const [u,c,h]=await Promise.all([button.boundingBox(),settings.boundingBox(),header.boundingBox()]);
        expect(u&&c&&h).toBeTruthy();
        expect(u!.x+u!.width).toBeLessThanOrEqual(c!.x);
        expect(c!.x+c!.width).toBeLessThanOrEqual(h!.x+h!.width+1);
        expect(Math.abs((u!.y+u!.height/2)-(c!.y+c!.height/2))).toBeLessThan(2);
        expect(await header.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
        if(width<940){
          const title=await header.locator(".header-title-stack").boundingBox();
          expect(title!.x+title!.width).toBeLessThanOrEqual(u!.x);
        }
      }
    }
    // Full host terminal retains the original behavior: no update button in its
    // immersive/ribbon header and no forced reload.
    await page.getByRole("link",{name:"Terminal",exact:true}).click();
    await expect(page.getByLabel("Interactive terminal")).toBeVisible();
    await expect(update(page)).toHaveCount(0);
    expect(f.reads()).toBe(1);
    await page.getByRole("link",{name:"Dash",exact:true}).click();
    await expect(update(page)).toBeVisible();
  }finally{await f.close();}
});

test("narrow header keeps update, Settings and multiple-server switcher readable without overlap",async({page,context})=>{
  await page.setViewportSize({width:320,height:850});
  const f=await originFixture(context,true);
  try{
    await initial(page,f.origin);
    f.deploy();await check(page);
    const header=page.locator("header.header");
    const switcher=header.getByRole("button",{name:profile.name});
    const button=header.getByRole("button",{name:"Update now",exact:true});
    const settings=header.getByRole("button",{name:"Settings",exact:true});
    await expect(button).toBeVisible();
    await expect(switcher).toBeVisible();
    const [t,s,u,c,h]=await Promise.all([header.locator(".header-title-stack").boundingBox(),switcher.boundingBox(),button.boundingBox(),settings.boundingBox(),header.boundingBox()]);
    expect(t!.y+t!.height).toBeLessThanOrEqual(s!.y);
    expect(s!.x+s!.width).toBeLessThanOrEqual(u!.x);
    expect(u!.x+u!.width).toBeLessThanOrEqual(c!.x);
    expect(c!.x+c!.width).toBeLessThanOrEqual(h!.x+h!.width+1);
    await switcher.click();
    await expect(page.getByRole("option",{name:"A second synthetic server with a long name"})).toBeVisible();
  }finally{await f.close();}
});

test("a connected terminal in another tab survives activation, and its own reload waits for explicit Update now",async({page,context})=>{
  const f=await originFixture(context);
  try{
    await initial(page,f.origin);
    const second=await context.newPage();
    await initial(second,f.origin);
    await second.getByRole("link",{name:"Terminal",exact:true}).click();
    const terminal=second.getByLabel("Interactive terminal");
    await expect(terminal).toBeVisible();
    await expect.poll(f.terminalOpens).toBe(1);
    f.deploy();
    await page.bringToFront();
    await check(page);
    await expect(update(page)).toBeVisible();
    await update(page).click();
    await expect.poll(f.reads).toBe(3);
    await installed(page,revisionB);
    await second.bringToFront();
    await expect(terminal).toBeVisible();
    expect(f.terminalCloses()).toBe(0);
    expect(f.terminalOpens()).toBe(1);
    await second.locator(".xterm-helper-textarea").focus();
    await second.keyboard.type("still here");
    await expect.poll(()=>f.inputs.join("")).toContain("still here");
    expect(f.reads()).toBe(3);
    await second.getByRole("link",{name:"Dash",exact:true}).click();
    await expect(update(second)).toBeVisible();
    await installed(second,revisionA);
    await update(second).click();
    await expect.poll(f.reads).toBe(4);
    await installed(second,revisionB);
  }finally{await f.close();}
});

test("an inline terminal blocks applying a waiting worker, without losing its active shell",async({page,context})=>{
  const f=await originFixture(context);
  try{
    await initial(page,f.origin);
    await page.getByRole("link",{name:"Docker",exact:true}).click();
    await page.getByRole("button",{name:"Open info for Fixture container"}).click();
    await page.getByRole("link",{name:"sh",exact:true}).click();
    const terminal=page.getByLabel("Interactive terminal");
    await expect(terminal).toBeVisible();
    await expect.poll(f.terminalOpens).toBe(1);
    f.deploy();
    await check(page);
    await expect(update(page)).toBeDisabled();
    await expect(page.getByText("Close the terminal before updating.")).toBeVisible();
    expect(f.reads()).toBe(1);
    expect(f.terminalCloses()).toBe(0);
    await page.getByRole("button",{name:"Disconnect",exact:true}).click();
    await page.getByRole("button",{name:"Close docker details dialog"}).click();
    await expect(update(page)).toBeEnabled();
    await update(page).click();
    await expect.poll(f.reads).toBe(2);
    await installed(page,revisionB);
    await expect(page).toHaveURL(/\/docker$/);
    await expect(page.getByRole("link",{name:"Docker",exact:true})).toHaveAttribute("aria-current","page");
  }finally{await f.close();}
});

test("offline pending update keeps the running build, reconnect allows apply, and offline reload retains new shell",async({page,context})=>{
  const f=await originFixture(context);
  try{
    await initial(page,f.origin);
    f.deploy();await check(page);
    await expect(update(page)).toBeVisible();
    f.offline(true);await context.setOffline(true);
    await expect(update(page)).toBeDisabled();
    await expect(page.getByText("Reconnect before updating.")).toBeVisible();
    expect(f.reads()).toBe(1);
    f.offline(false);await context.setOffline(false);
    await expect(update(page)).toBeEnabled();
    await update(page).click();
    await expect.poll(f.reads).toBe(2);
    await installed(page,revisionB);
    f.offline(true);await context.setOffline(true);
    await page.reload();
    await expect(page.getByText("Could not check server configuration. Retrying automatically.")).toBeVisible();
    expect(f.reads()).toBe(2);
    f.offline(false);await context.setOffline(false);
    await expect(page.getByRole("heading",{name:profile.name})).toBeVisible();
    await installed(page,revisionB);
  }finally{await f.close();}
});

test("a real precache installation failure is visible, preserves the incumbent, and can be retried",async({page,context})=>{
  const f=await originFixture(context);
  try{
    await initial(page,f.origin);
    f.deploy();f.failInstall(true);
    await check(page);
    await expect.poll(f.failedAssets).toBeGreaterThan(0);
    await expect(page.getByRole("button",{name:"Retry update",exact:true})).toBeVisible();
    await expect(page.getByText("The update could not be installed. Your current build is still running.")).toBeVisible();
    await installed(page,revisionA);
    expect(f.reads()).toBe(1);
    f.failInstall(false);
    await page.getByRole("button",{name:"Retry update",exact:true}).click();
    await expect(update(page)).toBeVisible();
    await update(page).click();
    await expect.poll(f.reads).toBe(2);
    await installed(page,revisionB);
  }finally{await f.close();}
});

test("an installed waiting worker that ignores activation reports a retryable failure without forcing reload",async({page,context})=>{
  const f=await originFixture(context);
  try{
    await page.clock.install();
    await initial(page,f.origin);
    f.ignoreActivation();f.deploy();
    await check(page);
    await expect(update(page)).toBeVisible();
    await update(page).click();
    await expect(page.getByText("Installing update…",{exact:true})).toBeVisible();
    await expect.poll(()=>page.evaluate(async()=>!!(await (await caches.open("fixture-activation")).match("/ignored")))).toBe(true);
    await page.clock.fastForward(15_000);
    await expect(page.getByText("The new build did not activate. Retry the update.")).toBeVisible();
    expect(f.reads()).toBe(1);
    await installed(page,revisionA);
    await page.getByRole("button",{name:"Retry update",exact:true}).click();
    await expect.poll(f.reads).toBe(2);
    await installed(page,revisionB);
    expect(f.reads()).toBe(2);
  }finally{await f.close();}
});
