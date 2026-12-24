import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { planTemplatePatch, templateRevision, type TemplateChange } from "./templatePatch.js";

/** An operator explicitly maps each managed container to its own existing
 * template. No MCP caller supplies a filesystem path or reads raw template
 * content. Live replacement is opt-in and never recreates a container. */
async function readExactUtf8(filename: string) {
  const data = await fs.readFile(filename);
  const value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  if (!Buffer.from(value, "utf8").equals(data)) throw new Error("Template is not lossless UTF-8");
  return value;
}

export class TemplateStore {
  private readonly active = new Set<string>();
  constructor(
    private readonly root: string,
    private readonly map: ReadonlyMap<string, string>,
    private readonly backupDir: string,
    private readonly applyEnabled = false,
  ) {}
  private async resolve(name: string) {
    const mapped = this.map.get(name);
    if (!mapped || path.basename(mapped) !== mapped || !mapped.endsWith(".xml"))
      throw new Error("Container has no mapped template");
    const root = await fs.realpath(this.root);
    const p = path.join(root, mapped);
    const info = await fs.lstat(p);
    if (!info.isFile() || info.isSymbolicLink() || (await fs.realpath(p)) !== p)
      throw new Error("Template must be an existing regular file");
    return { p, info };
  }
  async preview(name: string, changes: TemplateChange[]) {
    const { p } = await this.resolve(name);
    const plan = planTemplatePatch(await readExactUtf8(p), changes);
    return {
      name,
      originalRevision: plan.originalRevision,
      stagedRevision: plan.stagedRevision,
      diff: plan.diff,
      appliesTo: "template only; running container unchanged",
    };
  }
  async apply(
    name: string,
    changes: TemplateChange[],
    originalRevision: string,
    stagedRevision: string,
  ) {
    if (!this.applyEnabled) throw new Error("Template writes are disabled by default");
    if (this.active.has(name)) throw new Error("Template already has an active operation");
    this.active.add(name);
    let temp: string | undefined;
    let lock: string | undefined;
    try {
      const { p, info } = await this.resolve(name);
      const lockCandidate = path.join(path.dirname(p), "." + path.basename(p) + ".management.lock");
      const lockHandle = await fs.open(lockCandidate, "wx", 0o600);
      lock = lockCandidate;
      await lockHandle.close();
      const xml = await readExactUtf8(p);
      const plan = planTemplatePatch(xml, changes, originalRevision);
      if (plan.stagedRevision !== stagedRevision)
        throw new Error("Confirmed diff no longer matches; request a new preview");
      if (!plan.diff.length) return { name, revision: plan.originalRevision, changed: false };
      await fs.mkdir(this.backupDir, { recursive: true, mode: 0o700 });
      const backupInfo = await fs.lstat(this.backupDir);
      if (
        !backupInfo.isDirectory() ||
        backupInfo.isSymbolicLink() ||
        (backupInfo.mode & 0o077) !== 0
      )
        throw new Error("Template backups require a private directory (0700)");
      const backup = path.join(this.backupDir, randomUUID() + ".xml");
      await fs.writeFile(backup, xml, { flag: "wx", mode: 0o600 });
      temp = path.join(path.dirname(p), ".template-" + randomUUID() + ".tmp");
      const handle = await fs.open(temp, "wx", 0o600);
      try {
        await handle.writeFile(plan.xml, "utf8");
        // Preserve owner/group and permission bits; fail instead of changing
        // the file to a different identity or exposing its contents.
        const newInfo = await handle.stat();
        if (newInfo.uid !== info.uid || newInfo.gid !== info.gid)
          await handle.chown(info.uid, info.gid);
        await handle.chmod(info.mode & 0o777);
        await handle.sync();
      } finally {
        await handle.close();
      }
      const latest = await this.resolve(name);
      if (
        latest.p !== p ||
        latest.info.ino !== info.ino ||
        templateRevision(await readExactUtf8(p)) !== originalRevision
      )
        throw new Error("Template changed while preparing replacement; no write applied");
      await fs.rename(temp, p);
      temp = undefined;
      const actual = templateRevision(await readExactUtf8(p));
      if (actual !== stagedRevision)
        throw new Error("Replacement could not be verified; original backup retained");
      return {
        name,
        revision: actual,
        changed: true,
        backupId: path.basename(backup),
        appliesTo: "template only; running container unchanged",
        diff: plan.diff,
      };
    } finally {
      if (temp) await fs.unlink(temp).catch(() => {});
      if (lock) await fs.unlink(lock).catch(() => {});
      this.active.delete(name);
    }
  }
}
