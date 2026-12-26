import test from "node:test";
import assert from "node:assert/strict";
import {
  DockerManagement,
  createGraphqlClient,
  type Graphql,
  type Container,
} from "./dockerManagement.js";
const container: Container = {
  id: "docker:test",
  names: ["/fixture"],
  image: "registry.test/fixture:old",
  imageId: "sha256:old",
  state: "RUNNING",
  status: "Up",
};
test("fixed API URL and header, no redirects or upstream secret leak", async () => {
  const fetcher = (async (input, init) => {
    assert.equal(String(input), "https://example.test/graphql");
    assert.equal(init?.redirect, "error");
    assert.equal((init?.headers as Record<string, string>)["x-api-key"], "test-fixture");
    return new Response(JSON.stringify({ data: { ok: true } }));
  }) as typeof fetch;
  assert.deepEqual(
    await createGraphqlClient("https://example.test", "test-fixture", fetcher)("query Test { ok }"),
    { ok: true },
  );
  assert.throws(() => createGraphqlClient("http://example.test", "secret"), /HTTPS/);
  assert.throws(() => createGraphqlClient("https://example.test/other", "secret"), /origin/);
});
test("exact existing target and revision; unsupported and stale operations never write", async () => {
  let current = { ...container },
    mutations = 0;
  const gql: Graphql = async <T>(query: string) => {
    if (query.includes("McpDockerList")) return { docker: { containers: [current] } } as T;
    if (query.includes("McpDockerCapabilities"))
      return {
        __type: { fields: [{ name: "start" }, { name: "stop" }, { name: "updateContainer" }] },
      } as T;
    mutations++;
    if (query.includes("stop(id")) current = { ...current, state: "EXITED" };
    if (query.includes("start(id")) current = { ...current, state: "RUNNING" };
    return { docker: { stop: current, start: current, updateContainer: current } } as T;
  };
  const manager = new DockerManagement(gql, "mcp-self");
  await assert.rejects(() => manager.preview("fixt", "update"), /exact name/);
  await assert.rejects(() => manager.preview("--all", "stop"), /Invalid exact/);
  current = {...current, names:["/fixture","/mcp-self"]};
  await assert.rejects(() => manager.preview("fixture", "stop"), /service itself/);
  current = {...current, names:["/fixture"]};
  const plan = await manager.preview("fixture", "update");
  current = { ...current, imageId: "sha256:new" };
  await assert.rejects(() => manager.execute("fixture", "update", plan.revision), /changed/);
  assert.equal(mutations, 0);
  const restart = await manager.preview("fixture", "restart");
  assert.match(restart.warning, /Stops and then starts/);
  const result = await manager.execute("fixture", "restart", restart.revision);
  assert.equal(result.container.state, "RUNNING");
  assert.equal(mutations, 2);
});
