import {expect,test} from "@playwright/test";
import http from "node:http";
import {existsSync,readFileSync} from "node:fs";
import path from "node:path";

const dist=path.resolve(process.cwd(),"dist");
const staleHtml='<!doctype html><p>Old cached shell</p><script>const alreadyControlled=!!navigator.serviceWorker.controller; navigator.serviceWorker.register("/sw.js"); navigator.serviceWorker.addEventListener("controllerchange",()=>{if(alreadyControlled)location.reload()});</script>';
const staleWorker=`
self.addEventListener("install",e=>e.waitUntil(caches.open("unraid-pwa-pages").then(c=>c.put("/",new Response(${JSON.stringify(staleHtml)},{headers:{"content-type":"text/html"}}))).then(()=>self.skipWaiting())));
self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));
self.addEventListener("fetch",e=>{if(e.request.mode==="navigate")e.respondWith(caches.open("unraid-pwa-pages").then(c=>c.match("/")))});
`;

test("installed stale worker upgrades, serves current online HTML, discards previous private API/page caches and retains offline shell",async({page,context})=>{
  test.skip(!existsSync(path.join(dist,"sw.js")),"production build required (CI builds before browser tests)");
  let old=true;let navReads=0;let originOffline=false;
  const server=http.createServer((req,res)=>{
    // Chromium versions differ in whether context.setOffline also affects
    // requests initiated by a service worker. Make the origin unreachable too.
    if(originOffline){req.socket.destroy();return;}
    const url=new URL(req.url??"/","http://fixture.test");const p=url.pathname;
    const send=(type:string,body:string|Buffer)=>{res.setHeader("content-type",type);res.setHeader("cache-control","no-store");res.end(body);};
    if(old&&p==="/sw.js"){send("text/javascript",staleWorker);return;}
    if(old&&p==="/"){send("text/html",staleHtml);return;}
    if(p.startsWith("/api/")){
      send("application/json",JSON.stringify(p==="/api/servers/status"?{configured:false}:{}));return;
    }
    if(p==="/"||p==="/container-tool"||p==="/docker"){navReads++;send("text/html",readFileSync(path.join(dist,"index.html")));return;}
    if(p.startsWith("/assets/")||["/index.html","/sw.js","/clear-old-runtime-cache.js","/manifest.webmanifest","/icon.svg","/icon-192.png","/icon-512.png","/apple-touch-icon-180x180.png"].includes(p)||/^\/workbox-[-a-zA-Z0-9]+\.js$/.test(p)){
      const file=path.join(dist,p);
      if(existsSync(file)){send(p.endsWith(".html")?"text/html":p.endsWith(".js")?"text/javascript":p.endsWith(".css")?"text/css":p.endsWith(".png")?"image/png":"application/octet-stream",readFileSync(file));return;}
    }
    res.statusCode=404;res.end();
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+(server.address() as import("node:net").AddressInfo).port;
  try{
    await page.goto(origin);
    await expect(page.getByText("Old cached shell")).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller).catch(()=>false)).toBe(true);
    await page.reload();
    await expect(page.getByText("Old cached shell")).toBeVisible();
    await page.evaluate(async()=>{const c=await caches.open("unraid-pwa-data");await c.put("/api/servers/status",new Response('{"configured":true}'));});
    old=false;
    await page.evaluate(async()=>{await (await navigator.serviceWorker.getRegistration())?.update();}).catch(()=>{});
    // Legacy pages cannot display a prompt implemented in a future build.
    // The new worker must wait until the old client exits rather than
    // forcibly reload its possibly active terminal.
    await expect.poll(()=>page.evaluate(async()=>!!(await navigator.serviceWorker.getRegistration())?.waiting)).toBe(true);
    await expect(page.getByText("Old cached shell")).toBeVisible();
    await page.goto("about:blank");
    await expect.poll(async()=>{
      await page.goto(origin);
      return await page.getByText("First run setup").isVisible();
    },{timeout:15000}).toBe(true);
    await expect.poll(()=>page.evaluate(async()=>!(await caches.keys()).includes("unraid-pwa-data")&&!(await caches.keys()).includes("unraid-pwa-pages"))).toBe(true);
    const prior=navReads;await page.reload();
    await expect(page.getByText("First run setup")).toBeVisible();
    expect(navReads).toBeGreaterThan(prior);
    originOffline=true;
    await context.setOffline(true);
    // Wait for the newly loaded app to attempt its initial config request, not
    // merely for its initial offline hint. This also ensures its listeners are mounted.
    const configFailure=page.waitForEvent("requestfailed",{predicate:r=>new URL(r.url()).pathname==="/api/servers/status"&&r.failure()?.errorText!=="net::ERR_ABORTED"});
    await page.reload();
    await configFailure;
    await expect(page.getByText("Could not check server configuration. Retrying automatically.")).toBeVisible();
    // A direct page navigation must also boot the previously installed shell
    // offline rather than treating the new route as a network-only error page.
    const routeFailure=page.waitForEvent("requestfailed",{predicate:r=>new URL(r.url()).pathname==="/api/servers/status"&&r.failure()?.errorText!=="net::ERR_ABORTED"});
    await page.goto(origin+"/docker");
    await routeFailure;
    await expect(page).toHaveURL(origin+"/docker");
    await expect(page.getByText("Could not check server configuration. Retrying automatically.")).toBeVisible();
    originOffline=false;
    await context.setOffline(false);
    await expect.poll(()=>page.evaluate(()=>navigator.onLine)).toBe(true);
    await expect(page.getByText("First run setup")).toBeVisible({timeout:10000});
  }finally{
    await context.setOffline(false);await page.goto("about:blank").catch(()=>{});
    await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});
  }
});
