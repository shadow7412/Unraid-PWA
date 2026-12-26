import fs from "node:fs/promises";
import path from "node:path";
import { pinnedImageClient } from "./pinnedImage.js";
import { DockerManagement, createGraphqlClient } from "./dockerManagement.js";
import { TemplateStore } from "./templateStore.js";
import { createManagementApp } from "./mcpServer.js";

async function readSecret(name: string) {
  const filename = process.env[name];
  if (!filename) throw new Error(name + " must identify a private secret file");
  const stat = await fs.stat(filename);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0)
    throw new Error(name + " must be a private regular file (mode 0600 or stricter)");
  const secret = (await fs.readFile(filename, "utf8")).trim();
  if (!secret) throw new Error(name + " is empty");
  return secret;
}
const url = process.env.UNRAID_MCP_BASE_URL;
if (!url) throw new Error("UNRAID_MCP_BASE_URL is required");
const apiKey = await readSecret("UNRAID_MCP_API_KEY_FILE");
const bearer = await readSecret("UNRAID_MCP_BEARER_FILE");
const writesEnabled = process.env.UNRAID_MCP_WRITES === "true";
const selfName = process.env.UNRAID_MCP_SELF_CONTAINER;
if (writesEnabled && (!selfName || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(selfName)))
  throw new Error("Write-enabled MCP requires its exact UNRAID_MCP_SELF_CONTAINER name");
const manager = new DockerManagement(createGraphqlClient(url, apiKey, fetch, process.env.UNRAID_MCP_LOCAL_HTTP === "true"), selfName);
let templates: TemplateStore | undefined;
const root = process.env.UNRAID_MCP_TEMPLATE_ROOT,
  mapFile = process.env.UNRAID_MCP_TEMPLATE_MAP_FILE;
if (root || mapFile) {
  const backups = process.env.UNRAID_MCP_TEMPLATE_BACKUP_DIR;
  if (!root || !mapFile || !backups)
    throw new Error(
      "Template root, map file and private backup directory must be configured together",
    );
  const realBackup = path.resolve(backups),
    realRoot = path.resolve(root);
  if (realBackup === realRoot || realBackup.startsWith(realRoot + path.sep))
    throw new Error("Keep secret backups outside the template root");
  const raw = JSON.parse(await fs.readFile(mapFile, "utf8"));
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    !Object.values(raw).every((x) => typeof x === "string")
  )
    throw new Error("Template map must map exact container names to filenames");
  templates = new TemplateStore(
    realRoot,
    new Map(Object.entries(raw) as [string, string][]),
    realBackup,
    process.env.UNRAID_MCP_TEMPLATE_WRITE === "true",
  );
}
const origins = new Set(
  (process.env.UNRAID_MCP_ORIGINS ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean),
);
const auditPath = process.env.UNRAID_MCP_AUDIT_FILE;
if ((writesEnabled || process.env.UNRAID_MCP_TEMPLATE_WRITE === "true") && !auditPath)
  throw new Error("Write operations need a private UNRAID_MCP_AUDIT_FILE");
const audit = auditPath
  ? async (entry: { action: string; name: string; result: "requested" | "ok" | "failed" }) => {
      await fs.mkdir(path.dirname(auditPath), { recursive: true, mode: 0o700 });
      const handle = await fs.open(auditPath, "a", 0o600);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || (stat.mode & 0o077) !== 0)
          throw new Error("Audit log must be a private regular file");
        await handle.appendFile(
          JSON.stringify({ timestamp: new Date().toISOString(), ...entry }) + "\n",
          "utf8",
        );
      } finally {
        await handle.close();
      }
    }
  : undefined;
const app = createManagementApp({
  manager,
  templates,
  writesEnabled,
  bearer,
  origins,
  audit,
  pinned: process.env.UNRAID_MCP_DEPLOY_SOCKET ? pinnedImageClient(process.env.UNRAID_MCP_DEPLOY_SOCKET) : undefined,
});
const port = Number(process.env.UNRAID_MCP_PORT ?? 3002);
app.listen(port, process.env.UNRAID_MCP_HOST ?? "127.0.0.1", () =>
  console.log("Docker management MCP listening"),
);
