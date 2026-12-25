import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { TemplateStore } from "./templateStore.js";
test("revision-guarded, backed-up atomic template-only patch preserves untouched values", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "pwa-template-fixture-"));
  const root = path.join(base, "templates"),
    backups = path.join(base, "backups");
  await fs.mkdir(root);
  const filepath = path.join(root, "fixture.xml");
  const initial =
    '<Container><Repository>repo:old</Repository><Config Type="Label" Target="keep">keep</Config></Container>';
  await fs.writeFile(filepath, initial, { mode: 0o600 });
  try {
    const mapping = new Map([
      ["fixture", "fixture.xml"],
      ["outside", "../outside.xml"],
    ]);
    const changes = [{ kind: "repository" as const, value: "repo:new" }];
    const readonly = new TemplateStore(root, mapping, backups);
    const preview = await readonly.preview("fixture", changes);
    assert.equal(Object.hasOwn(preview, "xml"), false);
    await assert.rejects(
      () => readonly.apply("fixture", changes, preview.originalRevision, preview.stagedRevision),
      /disabled/,
    );
    const writable = new TemplateStore(root, mapping, backups, true);
    await assert.rejects(() => writable.preview("outside", changes), /mapped template/);
    await assert.rejects(
      () => writable.apply("fixture", changes, preview.originalRevision, "wrong"),
      /no longer matches/,
    );
    assert.equal(await fs.readFile(filepath, "utf8"), initial);
    const result = await writable.apply(
      "fixture",
      changes,
      preview.originalRevision,
      preview.stagedRevision,
    );
    assert.equal(result.changed, true);
    assert.equal(await fs.readFile(filepath, "utf8"), initial.replace("repo:old", "repo:new"));
    assert.equal((await fs.stat(filepath)).mode & 0o777, 0o600);
    assert.equal(await fs.readFile(path.join(backups, result.backupId!), "utf8"), initial);
    await assert.rejects(
      () => writable.apply("fixture", changes, preview.originalRevision, preview.stagedRevision),
      /revision changed/,
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
