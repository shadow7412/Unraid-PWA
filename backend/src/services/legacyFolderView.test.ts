import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapDocker } from "./mappers.js";
import { mapLegacyFolderView, withLegacyFolderView } from "./legacyFolderView.js";

const raw = { docker: { containers: [
  { id: "a", names: ["/alpha"], state: "RUNNING" },
  { id: "b", names: ["/beta"], state: "EXITED", labels: { "folder.view": "Services" } },
  { id: "c", names: ["/media-task"], state: "RUNNING" },
  { id: "d", names: ["/unmatched"], state: "RUNNING" },
] } };
const fixture = {
  first: { name: "Media", icon: "https://example.invalid/icon.png", regex: "^media-", containers: ["missing"], settings: {} },
  second: { name: "Services", icon: "javascript:alert(1)", regex: "[", containers: ["alpha", "media-task"], settings: { preview: true } },
  third: { name: "Empty", regex: "", containers: ["missing"] },
};

describe("legacy FolderView", () => {
  it("resolves explicit, regex and label groups without duplicates, stale rows or unsafe icons", () => {
    const rows = mapDocker(raw).containers.map(c => ({ id: c.id, name: c.name, label: c.id === "b" ? "Services" : undefined }));
    const value = { ...fixture, fourth: { name: "Catch unmatched", regex: "^unmatched$", containers: [] } };
    assert.deepEqual(mapLegacyFolderView(value, rows), [
      { type: "folder", id: "legacy:first", name: "Media", iconUrl: "https://example.invalid/icon.png", children: [] },
      { type: "folder", id: "legacy:second", name: "Services", children: [{ type: "container", containerId: "a" }, { type: "container", containerId: "c" }, { type: "container", containerId: "b" }] },
      { type: "folder", id: "legacy:third", name: "Empty", children: [] },
      { type: "folder", id: "legacy:fourth", name: "Catch unmatched", children: [{ type: "container", containerId: "d" }] },
    ]);
    assert.equal(mapLegacyFolderView([], rows), null);
  });
  it("preserves unmatched rows and scopes the optional metadata to the configured server", async () => {
    const dir = await mkdtemp(join(tmpdir(), "folder-view-test-"));
    try {
      const file = join(dir, "docker.json");
      await writeFile(file, JSON.stringify(fixture));
      const env = { UNRAID_BFF_FOLDER_VIEW_FILE: file, UNRAID_BFF_FOLDER_VIEW_SERVER_ID: "local-host" };
      const mapped = mapDocker(raw);
      const grouped = await withLegacyFolderView(mapped, raw, "local-host", env);
      assert.equal(grouped.organizerSource, "legacy");
      assert.deepEqual(grouped.organizer?.at(-1), {type:"container",containerId:"d"});
      assert.equal((await withLegacyFolderView(mapped, raw, "another-host", env)).organizerSource, "flat");
      const native = { ...mapped, organizer: [{ type: "folder" as const, id: "native", name: "Actual native group", children: [] }] };
      assert.deepEqual(await withLegacyFolderView(native, raw, "local-host", env), { ...native, organizerSource: "native" });
      await writeFile(file, "{");
      const malformed = await withLegacyFolderView(mapped, raw, "local-host", env);
      assert.equal(malformed.organizerSource, "flat");
      assert.equal(malformed.containers.length, mapped.containers.length);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
