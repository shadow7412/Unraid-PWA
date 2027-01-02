import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "node:test";
import express from "express";
import cookieParser from "cookie-parser";

const listen = (server: http.Server) => new Promise<number>(resolve => server.listen(0, "127.0.0.1", () => resolve((server.address() as import("node:net").AddressInfo).port)));
const close = (server: http.Server) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

it("Docker removal checks the confirmed state and dispatches within one native write lane", async () => {
  const cwd = process.cwd();
  const dir = await mkdtemp(path.join(tmpdir(), "docker-delete-serialization-"));
  const oldKey = process.env.UNRAID_BFF_ENCRYPTION_KEY;
  const id = "fixture:" + "a".repeat(64);
  let state: "RUNNING" | "EXITED" | null = "RUNNING";
  const ops: string[] = [];
  const removedStates: Array<"RUNNING" | "EXITED" | null> = [];
  const identityQueries: string[] = [];
  let identityGate: ReturnType<typeof deferred> | undefined;
  let enteredIdentity: ReturnType<typeof deferred> | undefined;
  let stopGate: ReturnType<typeof deferred> | undefined;
  let enteredStop: ReturnType<typeof deferred> | undefined;
  let rejectFreshRead = false;
  const native = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const op = body.query.match(/(?:query|mutation) (\w+)/)?.[1] ?? "unknown";
    ops.push(op);
    res.setHeader("content-type", "application/json");
    if (op === "DockerDeleteIdentity") {
      identityQueries.push(body.query);
      if (rejectFreshRead) return res.end(JSON.stringify({ errors: [{ message: 'Unknown argument "skipCache" on field "Docker.containers".' }] }));
      enteredIdentity?.resolve();
      await identityGate?.promise;
      return res.end(JSON.stringify({ data: { docker: { containers: state === null ? [] : [{ id, names: ["/Synthetic service"], state }] } } }));
    }
    if (op === "DockerAction") {
      enteredStop?.resolve();
      await stopGate?.promise;
      if (state === null) return res.end(JSON.stringify({ errors: [{ message: "Synthetic container no longer exists" }] }));
      state = "EXITED";
      return res.end(JSON.stringify({ data: { docker: { stop: { id } } } }));
    }
    if (op === "DockerDelete") {
      assert.deepEqual(body.variables, { id });
      removedStates.push(state);
      state = null;
      return res.end(JSON.stringify({ data: { docker: { removeContainer: true } } }));
    }
    res.statusCode = 500;
    res.end();
  });

  let bff: http.Server | undefined;
  try {
    process.chdir(dir);
    process.env.UNRAID_BFF_ENCRYPTION_KEY = "synthetic-delete-serialization";
    const port = await listen(native);
    const { saveServer } = await import("../services/secretStore.js");
    const { gqlRequest } = await import("../services/unraidClient.js");
    const { apiRouter } = await import("./api.js");
    const server = await saveServer({
      name: "Synthetic",
      accentColor: "#000",
      baseUrl: "http://127.0.0.1:" + port,
      apiKey: "synthetic",
      trustSelfSigned: false,
      scopes: ["docker:update_any", "docker:delete_any"],
      createdAt: "",
    });
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use("/api", apiRouter);
    bff = http.createServer(app);
    const origin = "http://127.0.0.1:" + await listen(bff);
    const remove = () => fetch(origin + "/api/docker/" + encodeURIComponent(id) + "/delete", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "unpwa_csrf=fixture",
        "x-csrf-token": "fixture",
        "x-unraid-server-id": server.id,
      },
      body: JSON.stringify({ name: "Synthetic service", state: "RUNNING" }),
    });
    const stop = () => gqlRequest("mutation DockerAction($id: PrefixedID!) { docker { stop(id: $id) { id } } }", { id }, server);

    // Another PWA client queues a state change during the live identity read.
    // It may run before the complete delete transaction or after it, but not
    // between the identity read and the forceful native removal.
    identityGate = deferred();
    enteredIdentity = deferred();
    const deletion = remove();
    await enteredIdentity.promise;
    const queuedStop = stop().catch(() => undefined);
    identityGate.resolve();
    const result = await deletion;
    await queuedStop;
    assert.equal(result.status, 200);
    assert.deepEqual(removedStates, ["RUNNING"]);
    assert.deepEqual(ops, ["DockerDeleteIdentity", "DockerDelete", "DockerAction"]);

    // A stop already ahead of deletion in the same lane must be reflected in
    // the fresh read; the stale RUNNING confirmation must fail closed.
    state = "RUNNING";
    ops.length = 0;
    identityGate = undefined;
    enteredIdentity = undefined;
    stopGate = deferred();
    enteredStop = deferred();
    const earlierStop = stop();
    await enteredStop.promise;
    const staleDeletion = remove();
    stopGate.resolve();
    await earlierStop;
    assert.equal((await staleDeletion).status, 409);
    assert.deepEqual(removedStates, ["RUNNING"]);
    assert.deepEqual(ops, ["DockerAction", "DockerDeleteIdentity"]);
    // Do not fall back to a potentially cached identity read if an older
    // native schema does not support the explicit freshness argument.
    state = "RUNNING";
    ops.length = 0;
    rejectFreshRead = true;
    assert.equal((await remove()).status, 500);
    assert.deepEqual(removedStates, ["RUNNING"]);
    assert.deepEqual(ops, ["DockerDeleteIdentity"]);
    for (const query of identityQueries) assert.match(query, /containers\(skipCache:\s*true\)/);
  } finally {
    identityGate?.resolve();
    stopGate?.resolve();
    if (bff) await close(bff);
    await close(native);
    process.chdir(cwd);
    if (oldKey === undefined) delete process.env.UNRAID_BFF_ENCRYPTION_KEY;
    else process.env.UNRAID_BFF_ENCRYPTION_KEY = oldKey;
    await rm(dir, { recursive: true, force: true });
  }
});
