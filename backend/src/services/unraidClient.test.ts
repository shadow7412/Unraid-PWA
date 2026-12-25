import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasWriteScopes,validateDockerLogs } from "./unraidClient.js";

describe("hasWriteScopes", () => {
  it("accepts explicit write-like scopes", () => {
    assert.equal(hasWriteScopes(["docker:update_any"]), true);
    assert.equal(hasWriteScopes(["admin"]), true);
  });

  it("defaults to true when scopes are uncertain", () => {
    assert.equal(hasWriteScopes([]), true);
    assert.equal(hasWriteScopes(["read:monitoring"]), true);
  });

  it("returns false for clearly read-only scope sets", () => {
    assert.equal(hasWriteScopes(["read:docker", "read:vms", "read:array"]), false);
  });
});


describe("container logs",()=>{
  it("accepts the exact immutable target and preserves native message text",()=>{
    const id="docker:"+"a".repeat(64);
    assert.deepEqual(validateDockerLogs(id,{containerId:id,lines:[{timestamp:"2026-01-01T00:00:00Z",message:"<literal>"}],cursor:"ignored"}),{containerId:id,lines:[{timestamp:"2026-01-01T00:00:00Z",message:"<literal>"}]});
  });
  it("rejects cross-target responses and malformed content",()=>{
    assert.throws(()=>validateDockerLogs("wanted",{containerId:"other",lines:[]}));
    assert.throws(()=>validateDockerLogs("wanted",{containerId:"wanted",lines:[{message:42}]}));
  });
});
