import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createManagementApp } from "./mcpServer.js";
import { DockerManagement, type Graphql } from "./dockerManagement.js";
const bearer = "fixture-bearer-secret-not-used-in-production";
test("real HTTP MCP requires a scoped token, rejects browser origins, exposes only typed management tools", async () => {
  const gql: Graphql = async <T>() =>
    ({
      docker: {
        containers: [
          {
            id: "docker:fixture",
            names: ["/fixture"],
            image: "fixture:tag",
            imageId: "sha256:fixture",
            state: "RUNNING",
            status: "Up",
            labels: { secret: "not-returned" },
          },
        ],
      },
    }) as T;
  const manager = new DockerManagement(gql, "mcp-self");
  const app = createManagementApp({ manager, writesEnabled: true, bearer });
  const http = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => http.once("listening", r));
  const url = "http://127.0.0.1:" + (http.address() as AddressInfo).port + "/mcp";
  const request = (method: string, params: unknown, token?: string, origin?: string) =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: "Bearer " + token } : {}),
        ...(origin ? { origin } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  try {
    assert.equal((await request("tools/list", {})).status, 401);
    assert.equal((await request("tools/list", {}, bearer, "https://evil.test")).status, 403);
    const init = await request(
      "initialize",
      {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "fixture", version: "1" },
      },
      bearer,
    );
    assert.equal(init.status, 200);
    const listed = (await (await request("tools/list", {}, bearer)).json()) as {
      result: { tools: { name: string }[] };
    };
    assert.deepEqual(listed.result.tools.map((t) => t.name).sort(), [
      "execute_docker_action",
      "list_docker_containers",
      "preview_docker_action",
    ]);
    const called = await (
      await request("tools/call", { name: "list_docker_containers", arguments: {} }, bearer)
    ).text();
    assert.ok(called.includes("fixture:tag"));
    assert.ok(!called.includes("not-returned"));
    const rejected = await (
      await request(
        "tools/call",
        { name: "preview_docker_action", arguments: { name: "unknown", action: "stop" } },
        bearer,
      )
    ).text();
    assert.ok(rejected.includes("exact name"));
  } finally {
    await new Promise<void>((r) => http.close(() => r()));
  }
});

test("HTTP MCP previews a byte-preserving template diff, confirms revisions, and rejects stale writes", async () => {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const os = await import("node:os");
  const { TemplateStore } = await import("./templateStore.js");
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-diff-fixture-"));
  const templates = path.join(base, "templates");
  await fs.mkdir(templates);
  const filename = path.join(templates, "fixture.xml");
  const xml =
    '<Container><Repository>repo:old</Repository><Config Type="Label" Target="keep">keep</Config><Config Type="Variable" Target="PASSWORD">private-fixture-secret</Config></Container>';
  await fs.writeFile(filename, xml, { mode: 0o600 });
  const gql: Graphql = async <T>() => ({ docker: { containers: [{id:"docker:fixture",names:["/fixture"],image:"repo:old",imageId:"sha256:old",state:"RUNNING",status:"Up"}] } }) as T;
  const events: unknown[] = [];
  const app = createManagementApp({
    manager: new DockerManagement(gql, "mcp-self"),
    writesEnabled: true,
    bearer,
    templates: new TemplateStore(
      templates,
      new Map([["fixture", "fixture.xml"]]),
      path.join(base, "backup"),
      true,
    ),
    audit: async (entry) => {
      events.push(entry);
    },
  });
  const http = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => http.once("listening", r));
  const endpoint = "http://127.0.0.1:" + (http.address() as AddressInfo).port + "/mcp";
  const call = async (name: string, args: unknown) => {
    const r = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer " + bearer,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const text = await r.text();
    assert.ok(!text.includes("private-fixture-secret"));
    return JSON.parse(text).result as { isError?: boolean; content: { text: string }[] };
  };
  try {
    const changes = [{ kind: "repository", value: "repo:new" }];
    const preview = JSON.parse(
      (await call("preview_container_config_diff", { name: "fixture", changes })).content[0].text,
    );
    assert.deepEqual(
      preview.diff.map((d: { field: string }) => d.field),
      ["Repository"],
    );
    assert.equal(await fs.readFile(filename, "utf8"), xml);
    assert.ok(!Object.hasOwn(preview, "xml"));
    const applied = await call("apply_container_config_diff", {
      name: "fixture",
      changes,
      originalRevision: preview.originalRevision,
      stagedRevision: preview.stagedRevision,
    });
    assert.equal(applied.isError, undefined);
    assert.equal(await fs.readFile(filename, "utf8"), xml.replace("repo:old", "repo:new"));
    const again = await call("apply_container_config_diff", {
      name: "fixture",
      changes,
      originalRevision: preview.originalRevision,
      stagedRevision: preview.stagedRevision,
    });
    assert.equal(again.isError, true);
    assert.equal(events.length, 4);
  } finally {
    await new Promise<void>((r) => http.close(() => r()));
    await fs.rm(base, { recursive: true, force: true });
  }
});

test("HTTP MCP previews a tag on any exact existing target and applies only the immutable approved candidate", async () => {
  const requests: unknown[] = [];
  const pin = "registry.test/unlisted@sha256:" + "a".repeat(64);
  const revision = "b".repeat(64);
  const gql: Graphql = async <T>() => ({ docker: { containers: [
    {id:"docker:unlisted",names:["/unlisted"],image:"registry.test/unlisted:old",imageId:"sha256:old",state:"RUNNING",status:"Up"},
    {id:"docker:management",names:["/management"],image:"registry.test/management:old",imageId:"sha256:mcp",state:"RUNNING",status:"Up"},
  ]}}) as T;
  const app = createManagementApp({manager:new DockerManagement(gql,"management"),writesEnabled:true,bearer,pinned:async request=>{requests.push(request);return {to:pin,revision,tag:"2027-RC"};}});
  const http = app.listen(0,"127.0.0.1"); await new Promise<void>(r=>http.once("listening",r));
  const call=async (name:string,args:unknown)=>{
    const response=await fetch("http://127.0.0.1:"+(http.address() as AddressInfo).port+"/mcp",{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream",authorization:"Bearer "+bearer},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})});
    return (await response.json()).result;
  };
  try {
    const preview=await call("preview_pinned_image_deployment",{name:"unlisted",image:"2027-RC"});
    assert.equal(preview.isError,undefined);
    assert.equal(JSON.parse(preview.content[0].text).to,pin);
    const result=await call("deploy_pinned_image",{name:"unlisted",image:pin,revision,tag:"2027-RC"});
    assert.equal(result.isError,undefined);
    assert.deepEqual(requests,[{action:"preview",name:"unlisted",image:"2027-RC"},{action:"apply",name:"unlisted",image:pin,revision,tag:"2027-RC"}]);
    assert.equal((await call("deploy_pinned_image",{name:"unlisted",image:"2027-RC",revision})).isError,true);
    assert.equal((await call("preview_pinned_image_deployment",{name:"missing",image:"2027-RC"})).isError,true);
    assert.equal((await call("preview_pinned_image_deployment",{name:"management",image:"2027-RC"})).isError,true);
    assert.equal(requests.length,2);
  } finally {await new Promise<void>(r=>http.close(()=>r()));}
});
