import { expect, test } from "@playwright/test";
import {dashboardSnapshot} from "./overview-fixture";

const container = (id: string, name: string, image: string, status = "running") => ({
  id, name, image, status, stateLabel: status.toUpperCase(), iconUrl: "", network: "bridge",
  endpoint: "-", ports: "-", createdAt: "-", autoStart: true as boolean | null,
});
const containers = [
  container("a", "Alpha", "example/alpha"),
  container("b", "Beta", "example/beta", "stopped"),
  container("c", "Gamma", "example/gamma"),
];
const organizer = [
  { type: "folder", id: "services", name: "Services", children: [
    { type: "folder", id: "media", name: "Media", children: [{ type: "container", containerId: "a" }] },
    { type: "container", containerId: "b" },
  ] },
  { type: "folder", id: "empty", name: "Empty", children: [] },
  { type: "container", containerId: "c" },
];

type MockOptions = {
  write?: boolean;
  deleteAllowed?:boolean;
  deleteRequests?:Array<{path:string;serverId:string|undefined;body:unknown}>;
  rows?: typeof containers;
  getLayout?: () => unknown;
  getServerId?: () => string;
  statusGate?: Promise<void>;
  configured?: boolean;
  statusFailure?: boolean;
  requests?: Array<{ path: string; serverId: string | undefined }>;
  failId?: string;
  actionGate?: Promise<void>;
  allowSetup?: boolean;
  progressive?: () => {layout:unknown;refreshing:boolean;stale:boolean};
};
async function mockApi(page: import("@playwright/test").Page, layout: unknown, options: MockOptions = {}) {
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/servers/status" && options.statusGate) await options.statusGate;
    if (pathname === "/api/servers/status" && options.statusFailure) {
      await route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Unavailable"}' });
      return;
    }
    const payloads: Record<string, unknown> = {
      "/api/servers/status": { configured: options.configured ?? true, id: "demo", name: "Demo", baseUrl: "http://example.test", scopes: options.write ? ["docker:update_any",...(options.deleteAllowed?["docker:delete_any"]:[])] : ["read:docker", "read:vms", "read:array"], canWrite: Boolean(options.write) },
      "/api/servers": { activeServerId: "demo", servers: [{ id: "demo", name: "Demo", baseUrl: "http://example.test", accentColor: "orange" }] },
      "/api/settings/app": { themeMode: "dark", accentColor: "orange" },
      "/api/overview": dashboardSnapshot({ cpuPercent: 0, memoryPercent: 0, parity: { status: "unknown" }, lastParityCheck: {}, ups: { devices: [] }, unreadNotifications: { total: 0 }, notifications: [], accessUrls: [] }),
      "/api/array": { devices: [] },
      "/api/shares": { shares: [] },
      "/api/vms": { vms: [] },
      "/api/docker": { summary: { running: (options.rows??containers).filter(c=>c.status==="running").length, stopped:(options.rows??containers).filter(c=>c.status==="stopped").length }, containers: options.rows ?? containers, organizer: options.getLayout ? options.getLayout() : layout, serverId: options.getServerId?.() ?? "demo" },
    };
    if(pathname==="/api/docker"&&route.request().headers()["x-unraid-docker-progressive"]==="1"&&options.progressive){
      const snapshot=options.progressive();
      const response={docker:{...(payloads[pathname] as object),organizer:snapshot.layout,organizerSource:snapshot.layout?"legacy":"flat"},updatedAt:Date.now(),refreshing:snapshot.refreshing,organizerRefreshing:snapshot.refreshing,stale:snapshot.stale};
      await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(response)});return;
    }
    if (pathname.startsWith("/api/docker/") && route.request().method() === "POST") {
      options.requests?.push({ path: pathname, serverId: route.request().headers()["x-unraid-server-id"] });
      if(pathname.endsWith("/delete"))options.deleteRequests?.push({path:pathname,serverId:route.request().headers()["x-unraid-server-id"],body:route.request().postDataJSON()});
      if(options.actionGate)await options.actionGate;
      const failed = pathname.includes(`/${options.failId}/`);
      await route.fulfill({ status: failed ? 403 : 200, contentType: "application/json", body: failed ? '{"error":"Permission denied"}' : '{"ok":true}' });
      return;
    }
    if (pathname.startsWith("/api/docker/")) {
      await route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payloads[pathname] ?? {}) });
  });
  await page.goto("/");
  if (options.allowSetup) return;
  await page.getByRole("button", { name: /docker/i }).first().click();
  await expect(page.getByRole("region",{name:"Docker overview"})).toBeVisible();
}

test("native nested folders collapse, search automatically opens matches, and retain details at mobile width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, organizer);
  const services = page.getByRole("button", { name: /Services 1\/2 running/ });
  await expect(services).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "Actions for Services" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Gamma" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Alpha" })).toHaveCount(0);
  await services.click();
  const media = page.getByRole("button", { name: /Media 1\/1 running/ });
  await expect(media).toHaveAttribute("aria-expanded", "false");
  await media.click();
  await expect(page.getByRole("heading", { name: "Alpha" })).toBeVisible();
  await page.getByRole("button", { name: "Open info for Alpha" }).click();
  await expect(page.getByRole("dialog", { name: "Docker details" })).toBeVisible();
  await page.getByRole("button", { name: "Close docker details dialog" }).click();
  await services.click();
  const search = page.getByRole("textbox", { name: "Search containers or folders" });
  await search.fill("alpha");
  await expect(page.getByRole("button", { name: /Services 1\/2 running/ })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("heading", { name: "Alpha" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Beta" })).toHaveCount(0);
  await search.fill("services");
  await expect(page.getByRole("heading", { name: "Alpha" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Beta" })).toBeVisible();
  await search.fill("missing");
  await expect(page.getByText("No matching containers or folders")).toBeVisible();
  await search.clear();
  await expect(services).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("heading", { name: "Gamma" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Empty 0\/0 running/ })).toBeVisible();
  const body = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, viewport: window.innerWidth }));
  expect(body.width).toBeLessThanOrEqual(body.viewport);
});

test("legacy API with no organizer remains a searchable flat list; desktop width is not mobile capped", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(page, null);
  await expect(page.getByRole("heading", { name: "Alpha" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Gamma" })).toBeVisible();
  await page.getByRole("textbox", { name: "Search containers or folders" }).fill("beta");
  await expect(page.getByRole("heading", { name: "Beta" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Gamma" })).toHaveCount(0);
  const panel = await page.locator(".panel").boundingBox();
  expect(panel?.width ?? 0).toBeGreaterThan(900);
});

test("scope-safe folder actions confirm exact whole-folder targets, dedupe, and report partial results", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const rows = [...containers, container("d", "Delta", "example/delta"), container("e", "Unknown", "example/unknown", "unknown")];
  const layout = [
    { type: "folder", id: "services", name: "Services", children: [
      { type: "folder", id: "media", name: "Media", children: [{ type: "container", containerId: "a" }] },
      { type: "container", containerId: "a" },
      { type: "container", containerId: "b" },
      { type: "container", containerId: "d" },
      { type: "container", containerId: "e" },
    ] },
    { type: "container", containerId: "c" },
  ];
  const requests: Array<{ path: string; serverId: string | undefined }> = [];
  // No real backend receives these requests; all responses and IDs are fixtures.
  await mockApi(page, layout, { write: true, rows, requests, failId: "d" });
  await expect(page.getByRole("button", {name: /Services 2\/4 running/})).toBeVisible();
  await page.getByRole("textbox", {name:"Search containers or folders"}).fill("alpha");
  await expect(page.getByRole("button", {name: /Services 2\/4 running/})).toBeVisible();
  await page.getByRole("button",{name:"Actions for Services"}).click();
  const dialog = page.getByRole("dialog",{name:"Folder actions for Services"});
  await expect(dialog.getByText("Whole folder, including all descendants (4). Unknown states are skipped.")).toBeVisible();
  await dialog.getByRole("button",{name:"Stop all (2)"}).click();
  await expect(dialog.getByText("Will request stop")).toHaveCount(2);
  expect(requests).toEqual([]);
  await dialog.getByRole("button",{name:"Cancel"}).click();
  expect(requests).toEqual([]);
  await page.getByRole("button",{name:"Actions for Services"}).click();
  await dialog.getByRole("button",{name:"Stop all (2)"}).click();
  await dialog.getByRole("button",{name:"Confirm stop 2"}).click();
  await expect(dialog.getByText("1 failed or unconfirmed.", { exact:false })).toBeVisible();
  expect(requests).toEqual([
    {path:"/api/docker/a/stop",serverId:"demo"},
    {path:"/api/docker/d/stop",serverId:"demo"},
  ]);
  await expect(dialog.getByText("Stop requested",{exact:true})).toHaveCount(1);
  await expect(dialog.getByText("Failed or unconfirmed: Permission denied")).toBeVisible();
  await expect(dialog.getByText("Skipped: already stopped")).toBeVisible();
  await expect(dialog.getByText("Skipped: state not known")).toBeVisible();
  await dialog.getByRole("button",{name:"Close"}).click();
  await page.getByRole("button",{name:"Actions for Services"}).click();
  await dialog.getByRole("button",{name:"Start all (1)"}).click();
  await dialog.getByRole("button",{name:"Confirm start 1"}).click();
  await expect(dialog.getByText("0 failed or unconfirmed.",{exact:false})).toBeVisible();
  expect(requests.at(-1)).toEqual({path:"/api/docker/b/start",serverId:"demo"});
  expect(requests).toHaveLength(3);
});

test("changed membership or server invalidates confirmation before any write", async ({page}) => {
  let liveLayout: unknown = organizer;
  let serverId = "demo";
  const requests: Array<{path:string;serverId:string|undefined}> = [];
  await mockApi(page, organizer, {write:true,requests,getLayout:()=>liveLayout,getServerId:()=>serverId});
  await page.getByRole("button",{name:"Actions for Services"}).click();
  const dialog = page.getByRole("dialog",{name:"Folder actions for Services"});
  await dialog.getByRole("button",{name:"Stop all (1)"}).click();
  liveLayout = [{type:"folder",id:"services",name:"Services",children:[{type:"container",containerId:"a"},{type:"container",containerId:"c"}]}];
  await dialog.getByRole("button",{name:"Confirm stop 1"}).click();
  await expect(dialog.getByRole("alert")).toContainText("Folder membership changed");
  expect(requests).toEqual([]);
  await dialog.getByRole("button",{name:"Cancel"}).click();
  liveLayout = organizer;
  await page.getByRole("button",{name:"Actions for Services"}).click();
  await dialog.getByRole("button",{name:"Stop all (1)"}).click();
  serverId = "another-server";
  await dialog.getByRole("button",{name:"Confirm stop 1"}).click();
  await expect(dialog.getByRole("alert")).toContainText("Active server changed");
  expect(requests).toEqual([]);
});

test("startup waits for configured status, without first-run flash", async ({page}) => {
  let resolve!: () => void;
  const gate = new Promise<void>(r => { resolve = r; });
  await mockApi(page, organizer, {statusGate:gate,allowSetup:true});
  await expect(page.getByText("Connecting to Unraid",{exact:true})).toBeVisible();
  await expect(page.getByText("First run setup",{exact:true})).toHaveCount(0);
  resolve();
  await expect(page.locator("nav.tabbar").getByRole("button",{name:"Docker",exact:true})).toBeVisible();
  await expect(page.getByText("First run setup",{exact:true})).toHaveCount(0);
});

test("unconfigured status shows setup; failed initial status shows retry state", async ({page}) => {
  await mockApi(page, organizer, {configured:false,allowSetup:true});
  await expect(page.getByText("First run setup",{exact:true})).toBeVisible();
  await page.unroute("**/api/**");
  await mockApi(page, organizer, {statusFailure:true,allowSetup:true});
  await expect(page.getByText("Could not check server configuration. Retrying automatically.")).toBeVisible();
  await expect(page.getByText("First run setup",{exact:true})).toHaveCount(0);
});

test("small screen keeps complete status and compact digest, details preserve full image and autostart is truthful", async ({page})=>{
  await page.setViewportSize({width:320,height:700});
  const digest = "34435"+"a".repeat(59);
  const image = "verylong.registry.example/verylongorganisation/longrepository:version-2026@sha256:"+digest;
  const name = "Very-long-container-name-that-must-not-hide-status";
  const requests: Array<{path:string;serverId:string|undefined}> = [];
  await mockApi(page, null, {write:true,requests,rows:[
    container("a",name,image),
    {...container("b","Beta","example/beta:stable","stopped"),autoStart:false},
    {...container("c","Gamma","example/gamma"),autoStart:null}
  ]});
  const card = page.locator(".docker-container-card").filter({hasText:name});
  await expect(card.locator(".docker-image")).toHaveCount(0);
  await expect(card.getByRole("button",{name:"Open info for "+name})).toBeVisible();
  const dimensions = await card.evaluate(el=>{
    const icon = el.querySelector(".docker-tile-state")!;
    const p = icon.getBoundingClientRect(), c = el.getBoundingClientRect();
    return { noOverflow:document.documentElement.scrollWidth<=innerWidth, iconInside:p.right<=c.right, iconUnclipped:icon.scrollWidth<=icon.clientWidth };
  });
  expect(dimensions).toEqual({noOverflow:true,iconInside:true,iconUnclipped:true});
  await page.getByRole("button",{name:"Open info for "+name}).click();
  const dialog = page.getByRole("dialog",{name:"Docker details"});
  await expect(dialog.locator(".docker-dialog-image")).toHaveText(image.replace(digest,digest.slice(0,12)+"…"));
  await expect(dialog.locator(".docker-dialog-image")).toHaveAttribute("title",image);
  expect(await dialog.evaluate(el=>el.querySelector(".dialog")!.scrollWidth<=el.querySelector(".dialog")!.clientWidth)).toBeTruthy();
  await expect(dialog.getByRole("checkbox",{name:"Autostart"})).toBeChecked();
  await expect(dialog.getByRole("checkbox",{name:"Autostart"})).toBeDisabled();
  await expect(dialog.getByText(/Change in native Unraid/)).toBeVisible();
  await page.getByRole("button",{name:"Close docker details dialog"}).click();
  await page.getByRole("button",{name:"Open info for Gamma"}).click();
  await expect(dialog.getByText("Unknown",{exact:true})).toBeVisible();
  await expect(dialog.getByRole("checkbox",{name:"Autostart"})).toBeDisabled();
  expect(requests).toEqual([]);
});


test("progressive Docker starts showing inventory before folder metadata and disables stale actions",async({page})=>{
  await page.setViewportSize({width:390,height:844});
  let grouped=false,stale=false;
  await mockApi(page,organizer,{write:true,progressive:()=>({layout:grouped?organizer:null,refreshing:!grouped,stale})});
  await expect(page.getByRole("heading",{name:"Alpha"})).toBeVisible();
  await expect(page.getByText("No folder groups supplied by this server.")).toHaveCount(0);
  grouped=true;
  await expect(page.getByRole("button",{name:/Services 1\/2 running/})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Gamma"})).toBeVisible();
  await expect(page.getByRole("button",{name:"Actions for Services"})).toBeVisible();
  stale=true;
  await expect(page.getByText("Last known inventory · refresh unavailable")).toBeVisible({timeout:12000});
  await expect(page.getByRole("button",{name:"Actions for Services"})).toHaveCount(0);
  await expect(page.getByRole("heading",{name:"Gamma"})).toBeVisible();
});

test("container lifecycle is direct with pending feedback and no duplicate action",async({page})=>{
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>release=resolve);
  const requests:NonNullable<MockOptions["requests"]>=[];
  await mockApi(page,null,{write:true,requests,actionGate:gate,failId:"a"});
  await page.getByRole("button",{name:"Open info for Alpha"}).click();
  const dialog=page.getByRole("dialog",{name:"Docker details"});
  await expect(dialog.getByRole("button",{name:"Start",exact:true})).toHaveCount(0);
  const stop=dialog.getByRole("button",{name:"Stop",exact:true});
  const restart=dialog.getByRole("button",{name:"Restart",exact:true});
  await stop.click();
  await expect(stop).toHaveAttribute("aria-busy","true");
  await expect(restart).toBeDisabled();
  await expect(stop).toBeDisabled();
  await expect.poll(()=>requests).toEqual([{path:"/api/docker/a/stop",serverId:"demo"}]);
  expect(await page.getByText("Confirm action",{exact:true}).count()).toBe(0);
  release();
  await expect(stop).toBeEnabled();
  await expect(page.getByText(/Permission denied/)).toBeVisible();
  await page.getByRole("button",{name:"Close docker details dialog"}).click();
  await page.getByRole("button",{name:"Open info for Beta"}).click();
  await expect(dialog.getByRole("button",{name:"Start",exact:true})).toBeEnabled();
  await expect(dialog.getByRole("button",{name:"Stop",exact:true})).toHaveCount(0);
});
test("synthetic Docker tile prototype",async({page})=>{
  const names=["Media library","Photo service","Download manager","Audio library","Reverse proxy","Metrics","Automation","Backup worker","Document index","File browser","Log viewer","Development"];
  const demoRows=names.map((name,i)=>({...container("demo-"+i,name,"example/fixture",i%4===3?"stopped":"running"),updateStatus:i===1?"UPDATE_AVAILABLE":i===5?"REBUILD_READY":i===2?"UP_TO_DATE":undefined}));
  const groups=["Media","Infrastructure","Tools"].map((name,i)=>({type:"folder",id:"g"+i,name,children:demoRows.slice(i*4,i*4+4).map(c=>({type:"container",containerId:c.id}))}));
  await page.setViewportSize({width:1440,height:900});
  await mockApi(page,groups,{write:true,rows:demoRows});
  for(const name of ["Media","Infrastructure","Tools"])await page.getByRole("button",{name:new RegExp(name+" 3/4 running")}).click();
  await expect(page.getByText("Update available",{exact:true})).toBeVisible();
  expect(await page.locator(".docker-tiles").first().evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(" ").length)).toBeGreaterThan(2);
  if(process.env.DOCKER_TILES_DESKTOP_SCREENSHOT)await page.screenshot({path:process.env.DOCKER_TILES_DESKTOP_SCREENSHOT,fullPage:true,animations:"disabled"});
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  if(process.env.DOCKER_TILES_MOBILE_SCREENSHOT)await page.screenshot({path:process.env.DOCKER_TILES_MOBILE_SCREENSHOT,fullPage:false,animations:"disabled"});
});

test("Delete requires named destructive confirmation, keeps Cancel focused, then serializes a confirmed forced removal",async({page})=>{
  await page.setViewportSize({width:390,height:844});
  let release!:()=>void;const gate=new Promise<void>(resolve=>release=resolve);
  const id="a".repeat(64),rows=[container(id,"Synthetic service","example/image")];
  const requests:NonNullable<MockOptions["deleteRequests"]>=[];
  const options:MockOptions={write:true,deleteAllowed:true,rows,deleteRequests:requests,actionGate:gate,failId:id};
  await mockApi(page,null,options);
  await page.getByRole("button",{name:"Open info for Synthetic service"}).click();
  const details=page.getByRole("dialog",{name:"Docker details"});
  const remove=details.getByRole("button",{name:"Delete",exact:true});
  await remove.click();
  const confirm=page.getByRole("dialog",{name:"Delete Synthetic service?"});
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole("button",{name:"Cancel"})).toBeFocused();
  await expect(confirm).toContainText("forcibly stopped");
  await expect(confirm).toContainText("writable container layer will be deleted");
  await expect(confirm).toContainText("image, volumes, appdata and template are retained");
  await confirm.getByRole("button",{name:"Cancel"}).click();
  expect(requests).toEqual([]);
  await remove.click();
  await confirm.getByRole("button",{name:"Confirm delete"}).click();
  await expect(confirm).toHaveCount(0);
  await expect(remove).toHaveAttribute("aria-busy","true");
  await expect(remove).toBeDisabled();
  await expect(details.getByRole("button",{name:"Restart"})).toBeDisabled();
  await expect.poll(()=>requests).toEqual([{path:"/api/docker/"+id+"/delete",serverId:"demo",body:{name:"Synthetic service",state:"RUNNING"}}]);
  release();
  await expect(page.getByText(/Permission denied/)).toBeVisible();
  await expect(remove).toBeEnabled();
  options.failId=undefined;
  await remove.click();await confirm.getByRole("button",{name:"Confirm delete"}).click();
  await expect(details).toHaveCount(0);
  await expect(page.getByText("Container deleted.",{exact:true})).toBeVisible();
  expect(requests).toHaveLength(2);
});
test("Delete is not offered to update-only scopes",async({page})=>{
  const rows=[container("a".repeat(64),"Synthetic service","example/image"),container("short-id","Short","example/image")];
  // Explicit update permission is not equivalent to destructive permission.
  await mockApi(page,null,{write:true,rows});
  await page.getByRole("button",{name:"Open info for Synthetic service"}).click();
  await expect(page.getByRole("button",{name:"Delete",exact:true})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Stop",exact:true})).toBeEnabled();
});
test("Delete confirmation becomes unusable when the inventory is stale",async({page})=>{
  const id="b".repeat(64),rows=[container(id,"Synthetic service","example/image")];
  let stale=false;const requests:NonNullable<MockOptions["deleteRequests"]>=[];
  await mockApi(page,null,{write:true,deleteAllowed:true,rows,deleteRequests:requests,
    progressive:()=>({layout:null,refreshing:false,stale})});
  await page.getByRole("button",{name:"Open info for Synthetic service"}).click();
  await page.getByRole("button",{name:"Delete",exact:true}).click();
  const confirm=page.getByRole("dialog",{name:"Delete Synthetic service?"});
  await expect(confirm.getByRole("button",{name:"Confirm delete"})).toBeEnabled();
  stale=true;
  await expect(confirm.getByRole("button",{name:"Confirm delete"})).toBeDisabled({timeout:12000});
  expect(requests).toEqual([]);
});

for(const write of [true,false])test(`Delete rejects ${write?"missing full immutable ID":"read-only scopes"}`,async({page})=>{
  const rows=[container(write?"short-id":"a".repeat(64),"Synthetic service","example/image")];
  await mockApi(page,null,{write,deleteAllowed:true,rows});
  await page.getByRole("button",{name:"Open info for Synthetic service"}).click();
  await expect(page.getByRole("button",{name:"Delete",exact:true})).toHaveCount(0);
});
test("Changed container state invalidates a pending Delete confirmation",async({page})=>{
  const id="c".repeat(64),rows=[container(id,"Synthetic service","example/image")];
  const requests:NonNullable<MockOptions["deleteRequests"]>=[];
  await mockApi(page,null,{write:true,deleteAllowed:true,rows,deleteRequests:requests,progressive:()=>({layout:null,refreshing:false,stale:false})});
  await page.getByRole("button",{name:"Open info for Synthetic service"}).click();
  await page.getByRole("button",{name:"Delete",exact:true}).click();
  const confirm=page.getByRole("dialog",{name:"Delete Synthetic service?"});
  await expect(confirm.getByRole("button",{name:"Confirm delete"})).toBeEnabled();
  rows[0]={...rows[0],stateLabel:"EXITED",status:"stopped"};
  await expect(confirm.getByRole("button",{name:"Confirm delete"})).toBeDisabled({timeout:12000});
  expect(requests).toEqual([]);
});

for(const width of [320,1440])test(`Docker tiles use read-only state icons, not badges or power buttons (${width}px)`,async({page})=>{
  await page.setViewportSize({width,height:900});
  const rows=[
    {...container("run","Running service","example/run"),stateLabel:"RUNNING",updateStatus:"UPDATE_AVAILABLE"},
    {...container("stop","Stopped service","example/stop","stopped"),stateLabel:"EXITED"},
    {...container("pause","Paused service","example/pause","unknown"),stateLabel:"PAUSED"},
    {...container("restart","Restarting service","example/restart","unknown"),stateLabel:"RESTARTING"},
    {...container("unknown","Unknown service","example/unknown","unknown"),stateLabel:"UNKNOWN"},
  ];
  let stale=false;
  const requests:NonNullable<MockOptions["requests"]>=[];
  await mockApi(page,null,{write:true,requests,rows,progressive:()=>({layout:null,refreshing:false,stale})});
  const expected=[["Running","running","rgb(74, 222, 128)"],["Stopped","stopped","rgb(248, 113, 113)"],
    ["Paused","pending","rgb(251, 191, 36)"],["Restarting","pending","rgb(251, 191, 36)"],["Unknown","unknown","rgb(161, 161, 170)"]];
  for(const [label,tone,color] of expected){
    const tile=page.getByRole("button",{name:`Open info for ${label} service`});
    await expect(tile).toHaveAccessibleDescription(label);
    const icon=tile.getByRole("img",{name:label,exact:true});
    await expect(icon).toHaveAttribute("title",label);
    await expect(icon).toHaveClass(new RegExp(tone));
    await expect(icon).toHaveCSS("color",color);
    await expect(tile.locator(".pill,.docker-tile-info,button")).toHaveCount(0);
    expect(await tile.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBeTruthy();
  }
  const run=page.getByRole("button",{name:"Open info for Running service"});
  await expect(run.getByText("Update available")).toBeVisible();
  await run.getByRole("img",{name:"Running",exact:true}).click();
  await expect(page.getByRole("dialog",{name:"Docker details"})).toBeVisible();
  expect(requests).toEqual([]);
  await page.getByRole("button",{name:"Close docker details dialog"}).click();
  stale=true;
  await expect(run).toHaveAccessibleDescription("Last known state: Running",{timeout:12000});
  await expect(run.getByText("Update available")).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
});

type MotionRecord={kind:string;key:string;text:string;inert:boolean;hidden:boolean;pointerEvents:string};
async function recordLayoutMotion(page:import("@playwright/test").Page){
  await page.addInitScript(()=>{
    const recorded:MotionRecord[]=[];
    (window as unknown as {dockerMotion:MotionRecord[]}).dockerMotion=recorded;
    const original=Element.prototype.animate;
    Element.prototype.animate=function(frames,options){
      const kind=typeof options==="object"?options.id??"":"";
      if(kind.startsWith("docker-layout-")){
        const el=this as HTMLElement;
        recorded.push({kind,key:el.dataset.dockerLayoutKey??"",text:el.textContent??"",inert:el.inert,hidden:el.getAttribute("aria-hidden")==="true",pointerEvents:getComputedStyle(el).pointerEvents});
      }
      return original.call(this,frames,options);
    };
  });
  return ()=>page.evaluate(()=> (window as unknown as {dockerMotion:MotionRecord[]}).dockerMotion);
}
for(const reduced of ["no-preference","reduce"] as const)test(`only external snapshot layout changes animate, honoring ${reduced}`,async({page})=>{
  await page.setViewportSize({width:1440,height:900});await page.emulateMedia({reducedMotion:reduced});
  const readMotion=await recordLayoutMotion(page);
  const rows=[...containers];
  const requests:NonNullable<MockOptions["requests"]>=[];
  await mockApi(page,null,{write:true,rows,requests,progressive:()=>({layout:null,refreshing:false,stale:false})});
  await expect(page.getByRole("button",{name:"Open info for Alpha"})).toBeVisible();
  expect(await readMotion()).toEqual([]);
  // Real status/metrics sample: no structural change or animation.
  rows[0]={...rows[0],status:"stopped",stateLabel:"EXITED"};
  await expect(page.getByRole("button",{name:"Open info for Alpha"})).toHaveAccessibleDescription("Stopped",{timeout:12000});
  expect(await readMotion()).toEqual([]);
  // No local UI action or POST: an external inventory update adds, removes
  // and reorders containers in the next existing telemetry sample.
  rows.splice(0,rows.length,rows[2],rows[0],container("d","Delta","example/delta"));
  await expect(page.getByRole("button",{name:"Open info for Delta"})).toBeVisible({timeout:12000});
  await expect(page.getByRole("button",{name:"Open info for Beta"})).toHaveCount(0);
  const events=await readMotion();
  if(reduced==="reduce")expect(events).toEqual([]);
  else {
    expect(events.some(e=>e.kind==="docker-layout-move"&&e.key==="container:c")).toBeTruthy();
    expect(events.some(e=>e.kind==="docker-layout-enter"&&e.key==="container:d")).toBeTruthy();
    expect(events.some(e=>e.kind==="docker-layout-exit"&&e.text.includes("Beta")&&e.inert&&e.hidden&&e.pointerEvents==="none")).toBeTruthy();
  }
  await expect(page.locator(".docker-layout-ghost")).toHaveCount(0);
  await page.getByRole("button",{name:"Open info for Delta"}).click();
  await expect(page.getByRole("dialog",{name:"Docker details"})).toBeVisible();
  expect(requests).toEqual([]);
});
test("external folder changes animate cross-folder moves and headers, local expand/search does not",async({page})=>{
  await page.setViewportSize({width:1280,height:900});
  const readMotion=await recordLayoutMotion(page);
  const rows=[...containers];
  let layout:unknown=[{type:"folder",id:"f",name:"Services",children:[{type:"container",containerId:"a"}]},
    {type:"folder",id:"old",name:"Old folder",children:[]},
    {type:"container",containerId:"b"},{type:"container",containerId:"c"}];
  await mockApi(page,layout,{write:true,rows,progressive:()=>({layout,refreshing:false,stale:false})});
  await page.getByRole("button",{name:"Services 1/1 running"}).click();
  await expect(page.getByRole("button",{name:"Open info for Alpha"})).toBeVisible();
  expect(await readMotion()).toEqual([]);
  layout=[{type:"container",containerId:"c"},
    {type:"folder",id:"f",name:"Services",children:[{type:"container",containerId:"b"}]},
    {type:"folder",id:"new",name:"New folder",children:[]},
    {type:"container",containerId:"a"}];
  await expect(page.getByRole("button",{name:"Services 0/1 running"})).toBeVisible({timeout:12000});
  await expect(page.getByRole("button",{name:"New folder 0/0 running"})).toBeVisible();
  const events=await readMotion();
  for(const id of ["container:a","container:b","folder:organizer:f"])
    expect(events.some(e=>e.key===id&&e.kind==="docker-layout-move")).toBeTruthy();
  expect(events.some(e=>e.key==="folder:organizer:new"&&e.kind==="docker-layout-enter")).toBeTruthy();
  expect(events.some(e=>e.kind==="docker-layout-exit"&&e.text.includes("Old folder")&&e.inert)).toBeTruthy();
  await expect(page.locator(".docker-layout-ghost")).toHaveCount(0);
  const search=page.getByRole("textbox",{name:"Search containers or folders"});
  await search.fill("alpha");await expect(page.getByRole("button",{name:"Open info for Alpha"})).toBeVisible();
  expect(await readMotion()).toEqual(events);
});
