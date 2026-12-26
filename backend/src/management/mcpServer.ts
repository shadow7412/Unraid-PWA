import { createHash, timingSafeEqual } from "node:crypto";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as z from "zod/v4";
import { DockerManagement } from "./dockerManagement.js";
import type { PinnedImageClient } from "./pinnedImage.js";
import { TemplateStore } from "./templateStore.js";

const configType = z.enum(["Label", "Variable", "Path", "Port", "Device"]);
const change = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("repository"), value: z.string() }),
  z.object({ kind: z.literal("set"), type: configType, target: z.string(), value: z.string() }),
  z.object({
    kind: z.literal("add"),
    type: configType,
    target: z.string(),
    value: z.string(),
    name: z.string(),
    mode: z.string().optional(),
    masked: z.boolean().optional(),
  }),
  z.object({ kind: z.literal("remove"), type: configType, target: z.string() }),
]);
const actions = z.enum(["start", "stop", "restart", "update"]);
const revision = z.string().regex(/^[0-9a-f]{64}$/);
function digest(s: string) {
  return createHash("sha256").update(s).digest();
}
function bearerOk(header: string | undefined, bearer: string) {
  return typeof header === "string" && timingSafeEqual(digest(header), digest("Bearer " + bearer));
}
function toolResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}
function failure(e: unknown) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: e instanceof Error ? e.message : "Management operation failed",
      },
    ],
  };
}
type Dependencies = {
  manager: DockerManagement;
  pinned?: PinnedImageClient;
  templates?: TemplateStore;
  writesEnabled: boolean;
  bearer: string;
  origins?: ReadonlySet<string>;
  audit?: (entry: {
    action: string;
    name: string;
    result: "requested" | "ok" | "failed";
  }) => Promise<void>;
};
export function createManagementApp(deps: Dependencies) {
  if (Buffer.byteLength(deps.bearer) < 32)
    throw new Error("Configure a strong dedicated MCP bearer token");
  const app = express();
  app.disable("x-powered-by");
  app.use("/mcp", (req, res, next) => {
    if (!bearerOk(req.header("authorization"), deps.bearer)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const origin = req.header("origin");
    if (origin && !deps.origins?.has(origin)) {
      res.status(403).json({ error: "Origin not allowed" });
      return;
    }
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use("/mcp", express.json({ limit: "256kb" }));
  const allow = async (name: string) => {
    if (!deps.writesEnabled) throw new Error("Management writes are disabled");
    await deps.manager.exact(name);
  };
  const activeWrites = new Set<string>();
  async function audited<T>(name: string, action: string, fn: () => Promise<T>) {
    if (activeWrites.has(name))
      throw new Error("Another management action is active for this container");
    activeWrites.add(name);
    try {
      await deps.audit?.({ action, name, result: "requested" });
      let result: T;
      try {
        result = await fn();
      } catch (e) {
        await deps.audit?.({ action, name, result: "failed" });
        throw e;
      }
      try {
        await deps.audit?.({ action, name, result: "ok" });
      } catch {
        throw new Error(
          "Operation returned but audit result could not be recorded; inspect before retry",
        );
      }
      return result;
    } finally {
      activeWrites.delete(name);
    }
  }
  const makeServer = () => {
    const server = new McpServer({ name: "unraid-docker-management", version: "0.1.0" });
    server.registerTool(
      "list_docker_containers",
      {
        description:
          "Read container name, configured image, image ID, and state; no environment variables or labels are disclosed.",
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      },
      async () => {
        try {
          return toolResult(await deps.manager.list());
        } catch (e) {
          return failure(e);
        }
      },
    );
    server.registerTool(
      "preview_docker_action",
      {
        description:
          "Read-only plan for an exact existing container. Update means the current configured image/tag, not deployment of a different digest. Returns a revision to confirm.",
        inputSchema: { name: z.string(), action: actions },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      },
      async ({ name, action }) => {
        try {
          await allow(name);
          const plan = await deps.manager.preview(name, action);
          // The native update may reread the template, so pin its revision too.
          const templateRevision =
            action === "update"
              ? (await deps.templates?.preview(name, []))?.originalRevision
              : undefined;
          if (action === "update" && !templateRevision)
            throw new Error("Update requires a mapped template to protect its revision");
          return toolResult({ ...plan, templateRevision });
        } catch (e) {
          return failure(e);
        }
      },
    );
    server.registerTool(
      "execute_docker_action",
      {
        description:
          "Run only an approved, unchanged preview for this exact container. Updates reuse its existing configured image and template. Never retry an uncertain mutation.",
        inputSchema: {
          name: z.string(),
          action: actions,
          revision,
          templateRevision: revision.optional(),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      async ({ name, action, revision, templateRevision }) => {
        try {
          await allow(name);
          return toolResult(
            await audited(name, action, async () => {
              if (action === "update") {
                const current = (await deps.templates?.preview(name, []))?.originalRevision;
                if (!current || !templateRevision || current !== templateRevision)
                  throw new Error("Template changed or was not confirmed; request a new preview");
              }
              return deps.manager.execute(name, action, revision);
            }),
          );
        } catch (e) {
          return failure(e);
        }
      },
    );
    if (deps.pinned) {
      const pinned = deps.pinned;
      const image = z.string().regex(/^[a-z0-9][a-z0-9.:/_-]*@sha256:[0-9a-f]{64}$/);
      const tag = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/);
      const candidate = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.:/@-]*$/);
      server.registerTool("preview_pinned_image_deployment", {
        description: "Preview an exact existing container and a tag (or immutable image) in its current repository. Returns the resolved immutable image and revision; no image is pulled during preview.",
        inputSchema: {name: z.string(), image: candidate},
        annotations: {readOnlyHint:true, idempotentHint:true, openWorldHint:true},
      }, async ({name,image}) => {
        try { await allow(name); return toolResult(await pinned({action:"preview",name,image})); }
        catch (e) { return failure(e); }
      });
      server.registerTool("deploy_pinned_image", {
        description: "Deploy only the immutable image, revision, and optional tag returned by the approved preview; never resolve a mutable tag during apply. Preserves runtime configuration with verification and rollback.",
        inputSchema: {name: z.string(), image, revision, tag: tag.optional()},
        annotations: {readOnlyHint:false, destructiveHint:true, idempotentHint:false, openWorldHint:true},
      }, async ({name,image,revision,tag}) => {
        try { await allow(name); return toolResult(await audited(name,"pinned-image-deploy",()=>pinned({action:"apply",name,image,revision,tag}))); }
        catch (e) { return failure(e); }
      });
    }
    if (deps.templates) {
      const templates = deps.templates;
      server.registerTool(
        "preview_container_config_diff",
        {
          description:
            "Preview only explicitly requested repository or Config field changes to a mapped native Unraid XML template. All other bytes are preserved; secrets are redacted. The running container is unchanged.",
          inputSchema: { name: z.string(), changes: z.array(change) },
          annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        },
        async ({ name, changes }) => {
          try {
            await allow(name);
            return toolResult(await templates.preview(name, changes));
          } catch (e) {
            return failure(e);
          }
        },
      );
      server.registerTool(
        "apply_container_config_diff",
        {
          description:
            "With explicit approval, apply exactly the previewed patch to an opt-in mapped template, preserve unrelated bytes and retain a private backup. This does not recreate or edit the running container.",
          inputSchema: {
            name: z.string(),
            changes: z.array(change),
            originalRevision: revision,
            stagedRevision: revision,
          },
          annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({ name, changes, originalRevision, stagedRevision }) => {
          try {
            await allow(name);
            return toolResult(
              await audited(name, "template-config-patch", () =>
                templates.apply(name, changes, originalRevision, stagedRevision),
              ),
            );
          } catch (e) {
            return failure(e);
          }
        },
      );
    }
    return server;
  };
  app.post("/mcp", async (req, res) => {
    const server = makeServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch {
      if (!res.headersSent)
        res
          .status(500)
          .json({
            jsonrpc: "2.0",
            error: { code: -32603, message: "Management request failed" },
            id: null,
          });
    }
  });
  app.get("/mcp", (_req, res) => {
    res.status(405).send("Method not allowed");
  });
  app.delete("/mcp", (_req, res) => {
    res.status(405).send("Method not allowed");
  });
  app.get("/health", (_req, res) => res.json({ ok: true, service: "unraid-docker-mcp" }));
  return app;
}
