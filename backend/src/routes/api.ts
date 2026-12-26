import {ownerFolderCookie,verifyOwnerAccess,ownerFolderMembership} from "../services/ownerFolderView.js";
import { Router, type Request, type Response } from "express";
import { requireCsrf } from "../middleware/csrf.js";
import { writeRateLimit } from "../middleware/writeRateLimit.js";
import { writeAuditLog } from "../services/auditLog.js";
import { readProgressiveOverview,readCompatibleOverview,hasCurrentProgressiveNotification,invalidateProgressiveNotifications,forgetProgressiveOverview } from "../services/progressiveOverview.js";
import {
  deleteServer,
  getAppSettings,
  listServers,
  loadServer,
  loadServerById,
  saveServer,
  setActiveServer,
  updateServer,
  updateAppSettings,
} from "../services/secretStore.js";
import {
  archiveNotification,
  fetchUnassigned,
  fetchPhysicalDiskInventory,
  nativeProfileFingerprint,
  fetchDocker,
  readProgressiveDocker,needsOwnerFolders,
  fetchDockerIcon,
  fetchDockerLogs,
  hasWriteScopes,
  resolveServerName,
  runArrayAction,
  ArrayActionRejected,
  runContainerAction,
  deleteContainer,DockerDeleteRejected,isFullDockerId,DELETE_DOCKER_STATES,
  runVmAction,
  testConnection,
} from "../services/unraidClient.js";
import {
  parseAppSettingsUpdateBody,
  parseResourceId,
  parseServerConnectionTestBody,
  parseServerCreateBody,
  parseServerApiKeyBody,
  parseServerId,
  parseServerUpdateBody,
} from "./requestValidation.js";

import {physicalBayStore,parsePhysicalBayUpdate} from "../services/physicalBayStore.js";
import {fetchSharedView,renewTelemetryLease,telemetryTicket} from "../services/telemetrySocket.js";

export const apiRouter = Router();
apiRouter.post("/telemetry/ticket",requireCsrf,telemetryTicket);

const DOCKER_ACTIONS = ["start", "stop", "restart"] as const;
const VM_ACTIONS = ["start", "stop", "pause", "resume", "forceStop", "reboot", "reset"] as const;
const ARRAY_ACTIONS = ["start", "stop"] as const;

function toErrorDetail(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

function parseAction<T extends string>(value: string, supported: readonly T[]): T | null {
  if (supported.includes(value as T)) {
    return value as T;
  }
  return null;
}

function respondBadRequest(res: Response, error: string): void {
  res.status(400).json({ error });
}

function normalizeBaseUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

async function runAuditedAction(input: {
  action: string;
  target: string;
  run: () => Promise<void>;
}): Promise<void> {
  try {
    await input.run();
    await writeAuditLog({ action: input.action, target: input.target, result: "ok" });
  } catch (error) {
    await writeAuditLog({ action: input.action, target: input.target, result: "failed" });
    throw error;
  }
}

apiRouter.post("/servers/test", async (req, res) => {
  const parsedBody = parseServerConnectionTestBody(req.body);
  if (!parsedBody.ok) {
    respondBadRequest(res, parsedBody.error);
    return;
  }
  const { baseUrl, apiKey, trustSelfSigned } = parsedBody.value;

  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  if (!normalizedBaseUrl) {
    respondBadRequest(res, "baseUrl must be a valid http(s) URL");
    return;
  }

  try {
    const result = await testConnection(normalizedBaseUrl, apiKey, trustSelfSigned);
    res.json(result);
  } catch (error) {
    res.status(502).json({
      error: "Connection test failed",
      detail: toErrorDetail(error),
    });
  }
});

apiRouter.post("/servers", requireCsrf, writeRateLimit, async (req, res) => {
  const parsedBody = parseServerCreateBody(req.body);
  if (!parsedBody.ok) {
    respondBadRequest(res, parsedBody.error);
    return;
  }
  const { baseUrl, apiKey, requestedScopes, name, accentColor, trustSelfSigned } = parsedBody.value;

  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  if (!normalizedBaseUrl) {
    respondBadRequest(res, "baseUrl must be a valid http(s) URL");
    return;
  }

  try {
    const resolvedName =
      typeof name === "string" && name.trim()
        ? name.trim()
        : (await resolveServerName(normalizedBaseUrl, apiKey, trustSelfSigned)) ?? undefined;
    const server = await saveServer({
      name: resolvedName,
      accentColor,
      baseUrl: normalizedBaseUrl,
      apiKey,
      trustSelfSigned,
      scopes: requestedScopes,
      createdAt: new Date().toISOString(),
    });
    const activated = await setActiveServer(server.id);
    res.status(201).json({ ok: true, serverId: server.id, activated });
  } catch (error) {
    res.status(500).json({
      error: "Unable to store server credentials",
      detail: toErrorDetail(error),
    });
  }
});

apiRouter.get("/servers", async (_req, res) => {
  try {
    const data = await listServers();
    res.json({
      activeServerId: data.activeServerId,
      servers: data.servers.map((server) => ({
        id: server.id,
        name: server.name,
        accentColor: server.accentColor,
        baseUrl: server.baseUrl,
        trustSelfSigned: server.trustSelfSigned,
        scopes: server.scopes,
        createdAt: server.createdAt,
      })),
    });
  } catch (error) {
    res.status(500).json({ error: "Unable to list servers", detail: toErrorDetail(error) });
  }
});

apiRouter.put("/servers/:id", requireCsrf, writeRateLimit, async (req, res) => {
  try {
    const parsedServerId = parseServerId(req.params.id);
    if (!parsedServerId.ok) {
      respondBadRequest(res, parsedServerId.error);
      return;
    }
    const serverId = parsedServerId.value;

    const parsedBody = parseServerUpdateBody(req.body);
    if (!parsedBody.ok) {
      respondBadRequest(res, parsedBody.error);
      return;
    }
    const { name, trustSelfSigned, accentColor, apiKey } = parsedBody.value;

    let nextName = name;
    if (typeof name === "string" && name.trim().length === 0) {
      const server = await loadServerById(serverId);
      if (!server) {
        res.status(404).json({ error: "Server not found" });
        return;
      }
      nextName =
        (await resolveServerName(server.baseUrl, server.apiKey, server.trustSelfSigned)) ??
        server.name;
    }

    const ok = await updateServer(serverId, {
      name: nextName,
      trustSelfSigned,
      accentColor,
      apiKey,
    });
    if (!ok) {
      res.status(404).json({ error: "Server not found" });
      return;
    }

    if(apiKey!==undefined||trustSelfSigned!==undefined)forgetProgressiveOverview(serverId);
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: "Unable to update server", detail: toErrorDetail(error) });
  }
});

apiRouter.post("/servers/:id/test-key", requireCsrf, writeRateLimit, async (req, res) => {
  const parsedServerId = parseServerId(req.params.id);
  if (!parsedServerId.ok) {
    respondBadRequest(res, parsedServerId.error);
    return;
  }

  const parsedBody = parseServerApiKeyBody(req.body);
  if (!parsedBody.ok) {
    respondBadRequest(res, parsedBody.error);
    return;
  }

  try {
    const server = await loadServerById(parsedServerId.value);
    if (!server) {
      res.status(404).json({ error: "Server not found" });
      return;
    }

    const result = await testConnection(
      server.baseUrl,
      parsedBody.value.apiKey,
      server.trustSelfSigned,
    );
    res.json(result);
  } catch (error) {
    res.status(502).json({
      error: "API key test failed",
      detail: toErrorDetail(error),
    });
  }
});

apiRouter.post("/servers/:id/activate", requireCsrf, writeRateLimit, async (req, res) => {
  try {
    const parsedServerId = parseServerId(req.params.id);
    if (!parsedServerId.ok) {
      respondBadRequest(res, parsedServerId.error);
      return;
    }
    const serverId = parsedServerId.value;

    const ok = await setActiveServer(serverId);
    if (!ok) {
      res.status(404).json({ error: "Server not found" });
      return;
    }
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: "Unable to activate server", detail: toErrorDetail(error) });
  }
});

apiRouter.delete("/servers/:id", requireCsrf, writeRateLimit, async (req, res) => {
  try {
    const parsedServerId = parseServerId(req.params.id);
    if (!parsedServerId.ok) {
      respondBadRequest(res, parsedServerId.error);
      return;
    }
    const serverId = parsedServerId.value;

    const ok = await deleteServer(serverId);
    if (!ok) {
      res.status(404).json({ error: "Server not found" });
      return;
    }
    forgetProgressiveOverview(serverId);
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: "Unable to remove server", detail: toErrorDetail(error) });
  }
});

apiRouter.get("/servers/status", async (req, res) => {
  try {
    const server = await loadServer();
    if (!server) {
      res.json({ configured: false });
      return;
    }
    renewTelemetryLease(req,server);
    res.json({
      configured: true,
      id: server.id,
      name: server.name,
      accentColor: server.accentColor,
      baseUrl: server.baseUrl,
      trustSelfSigned: server.trustSelfSigned,
      scopes: server.scopes,
      canWrite: hasWriteScopes(server.scopes),
      createdAt: server.createdAt,
    });
  } catch (error) {
    res.status(500).json({ error: "Unable to load server status", detail: toErrorDetail(error) });
  }
});

// New clients bind reads to the selected profile. Legacy clients without
// the header retain their existing API, while a switch in another tab cannot
// be mistaken for current-profile telemetry.
async function scopedRead<T>(req:Request,res:Response,run:()=>Promise<T>){
  const expected=req.get("x-unraid-server-id");
  if(expected&&(await loadServer())?.id!==expected){res.status(409).json({error:"Active server changed"});return;}
  const value=await run();
  if(expected&&(await loadServer())?.id!==expected){res.status(409).json({error:"Active server changed"});return;}
  res.json(value);
}

apiRouter.get("/overview", async (req, res) => {
  try {
    const server=await loadServer();
    if(!server){res.status(409).json({error:"Server not configured"});return;}
    const expected=req.get("x-unraid-server-id");
    if(expected&&server.id!==expected){res.status(409).json({error:"Active server changed"});return;}
    res.setHeader("Cache-Control","no-store");
    if(req.query.part==="progressive"){
      res.json(readProgressiveOverview(server,req.query.intervalMs,req.query.cores==="1"));
      return;
    }
    const part=req.query.part==="core"?"core":req.query.part==="details"?"details":"full";
    const result=readCompatibleOverview(server,part,req.query.intervalMs);
    if(!result.overview){
      res.status(503).json({error:"Native telemetry not yet available; retry",...result.metadata});
      return;
    }
    res.json(result.overview);
  } catch (error) {
    res.status(500).json({
      error: "Overview fetch failed",
      detail: toErrorDetail(error),
    });
  }
});

apiRouter.get("/settings/app", async (_req, res) => {
  try {
    const settings = await getAppSettings();
    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: "Unable to load app settings", detail: toErrorDetail(error) });
  }
});

apiRouter.put("/settings/app", requireCsrf, writeRateLimit, async (req, res) => {
  try {
    const parsedBody = parseAppSettingsUpdateBody(req.body);
    if (!parsedBody.ok) {
      respondBadRequest(res, parsedBody.error);
      return;
    }

    const next = await updateAppSettings(parsedBody.value);
    res.json(next);
  } catch (error) {
    res.status(500).json({ error: "Unable to save app settings", detail: toErrorDetail(error) });
  }
});

apiRouter.get("/array", async (req, res) => {
  try {
    await scopedRead(req,res,()=>fetchSharedView("array"));
  } catch (error) {
    res.status(500).json({
      error: "Array fetch failed",
      detail: toErrorDetail(error),
    });
  }
});

apiRouter.get("/array/unassigned", async (req,res) => {
  const expected=req.get("x-unraid-server-id");
  res.setHeader("Cache-Control","no-store");
  if(!expected)return respondBadRequest(res,"Server ID required.");
  try { res.json(await fetchUnassigned(expected)); }
  catch(error){res.status(409).json({error:"Unable to read unassigned devices",detail:toErrorDetail(error)});}
});

apiRouter.get("/array/bays", async (req,res) => {
  res.setHeader("Cache-Control","no-store");
  try {
    const server=await loadServer();
    if(!server||req.get("x-unraid-server-id")!==server.id){res.status(409).json({error:"Active server changed."});return;}
    const result=await physicalBayStore.get(server);
    const current=await loadServer();
    if(!current||nativeProfileFingerprint(current)!==nativeProfileFingerprint(server)){res.status(409).json({error:"Active server changed."});return;}
    res.json(result);
  }catch{res.status(500).json({error:"Saved physical bay layout unavailable."});}
});

apiRouter.get("/array/bays/access", async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  try{
    const server=await loadServer();
    if(!server||req.get("x-unraid-server-id")!==server.id){res.status(409).json({error:"Active server changed."});return;}
    res.json({canEdit:await verifyOwnerAccess(server,ownerFolderCookie(req))});
  }catch{res.json({canEdit:false});}
});

apiRouter.put("/array/bays",requireCsrf,writeRateLimit,async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  try{
    const server=await loadServer();
    if(!server||req.get("x-unraid-server-id")!==server.id){res.status(409).json({error:"Active server changed."});return;}
    // Verify the existing owner-authenticated broker boundary every write;
    // neither a browser-provided identity nor a previously cached check counts.
    if(!await verifyOwnerAccess(server,ownerFolderCookie(req))){res.status(403).json({error:"Owner authorization required."});return;}
    const parsed=parsePhysicalBayUpdate(req.body);
    if(!parsed){respondBadRequest(res,"Invalid physical bay layout.");return;}
    const expected=nativeProfileFingerprint(server);
    const stillCurrent=async()=>{const current=await loadServer();return !!current&&nativeProfileFingerprint(current)===expected;};
    const result=await physicalBayStore.update(server,parsed,stillCurrent);
    if(result.status==="changed"){res.status(409).json({error:"Active server changed."});return;}
    if(result.status==="conflict"){res.status(409).json({error:"Another device changed the saved bay layout. Review it before saving again."});return;}
    res.json(result.current);
  }catch{res.status(500).json({error:"Unable to save physical bay layout."});}
});

apiRouter.get("/array/physical", async (req,res) => {
  const expected=req.get("x-unraid-server-id");
  res.setHeader("Cache-Control","no-store");
  if(!expected)return respondBadRequest(res,"Server ID required.");
  try { res.json(await fetchPhysicalDiskInventory(expected)); }
  catch { res.status(502).json({error:"Physical disk inventory unavailable."}); }
});

// Only the existing fixed broker operation is forwarded. Native organizer
// layouts have their own semantics and cannot be edited as FolderView JSON.
apiRouter.post("/docker/folder",requireCsrf,(req,res,next)=>["folder-save","folder-create"].includes(req.body?.action)?writeRateLimit(req,res,next):next(),async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  try{
    const server=await loadServer();
    if(!server||req.get("x-unraid-server-id")!==server.id){res.status(409).json({ok:false,error:"Active server changed"});return;}
    if(!hasWriteScopes(server.scopes)||!needsOwnerFolders(server)){res.status(403).json({ok:false,error:"Folder membership unavailable"});return;}
    const body=req.body;
    const keys=body?.action==="folder-create"?["id","action","revision","name"]:body?.action==="folder-load"?["id","action"]:body?.action==="folder-save"?["id","action","revision","folderId"]:[];
    if(!keys.length||!body||Object.keys(body).some(k=>!keys.includes(k))||typeof body.id!=="string"||!(/^[a-f0-9]{64}$/).test(body.id)||
      (body.action==="folder-save"&&(!(/^[a-f0-9]{64}$/).test(body.revision??"")||!(body.folderId===null||typeof body.folderId==="string")))||
      (body.action==="folder-create"&&(!(/^[a-f0-9]{64}$/).test(body.revision??"")||typeof body.name!=="string"||!body.name.trim()||/[<>\x00-\x1f\x7f-\x9f]/.test(body.name.trim())))){
      res.status(400).json({ok:false,error:"Invalid folder request"});return;
    }
    const reply=await ownerFolderMembership(server,ownerFolderCookie(req),body);
    const current=await loadServer();
    if(!current||nativeProfileFingerprint(current)!==nativeProfileFingerprint(server)){
      res.status(409).json({ok:false,error:"Active server changed; reload"});return;
    }
    res.status(reply.status).json(reply.body);
  }catch{res.status(502).json({ok:false,error:"Folder membership unavailable; reload to check current state"});}
});

apiRouter.get("/docker", async (req, res) => {
  try {
    if(req.get("x-unraid-docker-progressive")==="1"){
      const server=await loadServer();
      if(!server||req.get("x-unraid-server-id")!==server.id){res.status(409).json({error:"Active server changed"});return;}
      res.setHeader("Cache-Control","no-store");
      res.json(readProgressiveDocker(server,req.get("x-unraid-docker-interval"),ownerFolderCookie(req)));return;
    }
    await scopedRead(req,res,()=>fetchDocker(ownerFolderCookie(req)));
  } catch (error) {
    res.status(500).json({
      error: "Docker fetch failed",
      detail: toErrorDetail(error),
    });
  }
});

apiRouter.get("/docker/:id/logs", (req,res,next)=>{
  res.setHeader("Cache-Control", "no-store");
  next();
}, requireCsrf, async (req, res) => {
  const server = parseServerId(req.get("x-unraid-server-id"));
  const id = parseResourceId(req.params.id, "Container id");
  if (!server.ok || !id.ok) return respondBadRequest(res, "Server and container IDs required.");
  // No arbitrary query, command, remote URL, or host logs; Unraid's API
  // enforces its existing Docker READ scope for this exact ID.
  try { res.json(await fetchDockerLogs(server.value, id.value)); }
  catch { res.status(502).json({error:"Container logs unavailable. Check server selection, session and API support."}); }
});

apiRouter.get("/docker/:id/icon", async (req, res) => {
  try {
    const icon = await fetchDockerIcon(req.params.id,typeof req.query.serverId==="string"?req.query.serverId:undefined);
    if (!icon) {
      res.status(404).end();
      return;
    }
    res.setHeader("content-type", icon.contentType);
    res.setHeader("cache-control", "private, no-store");
    res.send(icon.data);
  } catch {
    res.status(404).end();
  }
});

apiRouter.get("/vms", async (req, res) => {
  try {
    await scopedRead(req,res,()=>fetchSharedView("vms"));
  } catch (error) {
    res.status(500).json({
      error: "VM fetch failed",
      detail: toErrorDetail(error),
    });
  }
});

apiRouter.get("/shares", async (req, res) => {
  try {
    await scopedRead(req,res,()=>fetchSharedView("shares"));
  } catch (error) {
    res.status(500).json({
      error: "Shares fetch failed",
      detail: toErrorDetail(error),
    });
  }
});

apiRouter.post(
  "/notifications/:id/archive",
  requireCsrf,
  writeRateLimit,
  async (req, res) => {
    const parsedNotificationId = parseResourceId(req.params.id, "Notification id");
    if (!parsedNotificationId.ok) {
      respondBadRequest(res, parsedNotificationId.error);
      return;
    }
    const notificationId = parsedNotificationId.value;

    try {
      const profile=await loadServer();
      if(!profile){res.status(409).json({error:"Server not configured"});return;}
      const expected=req.get("x-unraid-server-id");
      if(expected&&expected!==profile.id){res.status(409).json({error:"Active server changed"});return;}
      if(!hasCurrentProgressiveNotification(profile,notificationId)){
        res.status(409).json({error:"Notification data is stale or unavailable; refresh before archiving."});return;
      }
      // Invalidate before queuing the write to prevent duplicate old-client
      // actions and discard any pre-write notification refresh in flight.
      invalidateProgressiveNotifications(profile.id);
      await runAuditedAction({
        action: "notification:archive",
        target: notificationId,
        run: () => archiveNotification(notificationId,profile),
      });
      invalidateProgressiveNotifications(profile.id);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({
        error: "Archive notification failed",
        detail: toErrorDetail(error),
      });
    }
  },
);

// Destructive action stays separate from ordinary lifecycle actions.
apiRouter.post("/docker/:id/delete",requireCsrf,writeRateLimit,async(req,res)=>{
  const id=parseResourceId(req.params.id,"Container id");
  const server=parseServerId(req.get("x-unraid-server-id"));
  const {name,state}=req.body??{};
  if(!id.ok||!isFullDockerId(id.value)||!server.ok||typeof name!=="string"||!name||
    typeof state!=="string"||!DELETE_DOCKER_STATES.some(value=>value===state)){
    respondBadRequest(res,"Exact confirmed container identity, state and server are required.");return;
  }
  try{
    await runAuditedAction({action:"docker:delete",target:id.value,run:()=>deleteContainer(id.value,name,state,server.value)});
    res.json({ok:true});
  }catch(error){
    res.status(error instanceof DockerDeleteRejected?error.status:500).json({
      error:"Container deletion failed",detail:toErrorDetail(error),
    });
  }
});

apiRouter.post(
  "/docker/:id/:action",
  requireCsrf,
  writeRateLimit,
  async (req, res) => {
    const action = parseAction(req.params.action, DOCKER_ACTIONS);
    if (!action) {
      respondBadRequest(res, "Unsupported action");
      return;
    }
    const parsedId = parseResourceId(req.params.id, "Container id");
    if (!parsedId.ok) {
      respondBadRequest(res, parsedId.error);
      return;
    }
    const containerId = parsedId.value;
    const expected = req.get("x-unraid-server-id");
    const expectedServerId = expected === undefined ? undefined : parseServerId(expected);
    if (expectedServerId && !expectedServerId.ok) {
      respondBadRequest(res, expectedServerId.error);
      return;
    }

    try {
      await runAuditedAction({
        action,
        target: containerId,
        run: () => runContainerAction(containerId, action, expectedServerId?.value),
      });
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({
        error: "Container action failed",
        detail: toErrorDetail(error),
      });
    }
  },
);

apiRouter.post(
  "/vms/:id/:action",
  requireCsrf,
  writeRateLimit,
  async (req, res) => {
    const action = parseAction(req.params.action, VM_ACTIONS);
    if (!action) {
      respondBadRequest(res, "Unsupported action");
      return;
    }
    const parsedId = parseResourceId(req.params.id, "VM id");
    if (!parsedId.ok) {
      respondBadRequest(res, parsedId.error);
      return;
    }
    const vmId = parsedId.value;

    try {
      await runAuditedAction({
        action: `vm:${action}`,
        target: vmId,
        run: () => runVmAction(vmId, action),
      });
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({
        error: "VM action failed",
        detail: toErrorDetail(error),
      });
    }
  },
);

apiRouter.post(
  "/array/:action",
  requireCsrf,
  writeRateLimit,
  async (req, res) => {
    const action = parseAction(req.params.action, ARRAY_ACTIONS);
    if (!action) {
      respondBadRequest(res, "Unsupported action");
      return;
    }

    try {
      await runAuditedAction({
        action: `array:${action}`,
        target: "array",
        run: () => runArrayAction(action,req.get("x-unraid-server-id")),
      });
      res.json({ ok: true });
    } catch (error) {
      if(error instanceof ArrayActionRejected){res.status(error.status).json({error:error.message});return;}
      res.status(500).json({
        error: "Array action failed",
        detail: toErrorDetail(error),
      });
    }
  },
);
