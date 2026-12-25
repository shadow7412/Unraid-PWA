import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { isIP } from "node:net";
import ssh2 from "ssh2";

const { utils } = ssh2;
const serverId = /^[A-Za-z0-9_.:-]+$/;
const fingerprint = /^SHA256:[A-Za-z0-9+/]{43}$/;
const hostname = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*$/;
const fields = new Set(["host", "port", "username", "fingerprint", "allowHost", "privateKey"]);

export function validServerId(id) { return typeof id === "string" && serverId.test(id); }

function validate(input, previous) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k=>!fields.has(k))) throw new Error("Invalid SSH settings");
  const {host, port, username, fingerprint:pin, allowHost} = input;
  if (typeof host !== "string" || (!isIP(host) && !hostname.test(host))) throw new Error("Enter a hostname or IP address");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid SSH port");
  if (typeof username !== "string" || !/^[A-Za-z0-9_.-]+$/.test(username)) throw new Error("Invalid SSH username");
  if (typeof pin !== "string" || !fingerprint.test(pin)) throw new Error("Enter an independently verified SHA256 host key fingerprint");
  if (typeof allowHost !== "boolean") throw new Error("Select whether to enable the host shell");
  if (input.privateKey !== undefined && typeof input.privateKey !== "string") throw new Error("Invalid private key");
  const privateKey = input.privateKey?.trim() || previous?.privateKey;
  if (!privateKey) throw new Error("A dedicated private key is required");
  const key = utils.parseKey(privateKey);
  if (key instanceof Error || Array.isArray(key) || !key.isPrivateKey()) throw new Error("Enter an unencrypted SSH private key");
  // Reusing a key for changed host or host fingerprint is an explicit decision,
  // not an accidental redirect of an existing credential.
  if (previous && !input.privateKey?.trim() && (host !== previous.host || pin !== previous.fingerprint || username !== previous.username || port !== previous.port)) {
    throw new Error("Re-enter the dedicated private key when changing the SSH endpoint or identity");
  }
  return {host,port,username,fingerprint:pin,allowHost,privateKey,revision:randomUUID()};
}

export function sshProfile(id, record) {
  if (!record) return null;
  const pin = record.fingerprint.slice(7);
  return {serverId:id, allowHost:record.allowHost, revision:record.revision,
    ssh:{
      host:record.host, port:record.port, username:record.username, privateKey:record.privateKey,
      hostVerifier: key => timingSafeEqual(createHash("sha256").update(key).digest(),
        Buffer.from(pin, "base64")),
      readyTimeout:15_000, keepaliveInterval:15_000, keepaliveCountMax:3,
    }
  };
}

const publicRecord = (record) => record ? {
  configured:true, host:record.host, port:record.port, username:record.username,
  fingerprint:record.fingerprint, allowHost:record.allowHost,
} : {configured:false};

/** Encrypted credentials live solely in the isolated broker. Never expose the key in an API response. */
export class SshSettingsStore {
  constructor(file, key) {
    if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error("Expected 32-byte storage encryption key");
    this.file = file;
    this.key = key;
    this.records = new Map();
    try {
      const envelope = JSON.parse(readFileSync(file,"utf8"));
      const decipher = createDecipheriv("aes-256-gcm",key,Buffer.from(envelope.iv,"base64"));
      decipher.setAAD(Buffer.from("unraid-pwa-terminal-v1"));
      decipher.setAuthTag(Buffer.from(envelope.tag,"base64"));
      const records = JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.data,"base64")),decipher.final()]).toString());
      for(const [id,record] of Object.entries(records)) {
        if (!validServerId(id)) throw new Error("Invalid saved server identity");
        const checked=validate(recordToInput(record));
        if(typeof record.revision !== "string" || !record.revision) throw new Error("Invalid saved revision");
        this.records.set(id,{...checked,revision:record.revision});
      }
    } catch(error) {
      if(error.code !== "ENOENT") throw new Error("Unable to decrypt or validate terminal settings");
    }
  }
  public(id) { return publicRecord(this.records.get(id)); }
  profile(id) { return sshProfile(id,this.records.get(id)); }
  save(id,input) {
    if(!validServerId(id)) throw new Error("Invalid server identity");
    const record = validate(input,this.records.get(id));
    const next = new Map(this.records);next.set(id,record);
    this.persist(next);return publicRecord(record);
  }
  remove(id) {
    const next = new Map(this.records);next.delete(id);
    this.persist(next);
  }
  persist(next) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm",this.key,iv);
    cipher.setAAD(Buffer.from("unraid-pwa-terminal-v1"));
    const data=Buffer.concat([cipher.update(JSON.stringify(Object.fromEntries(next))),cipher.final()]);
    const temporary=this.file+"."+randomUUID()+".tmp";
    try {
      writeFileSync(temporary,JSON.stringify({iv:iv.toString("base64"),tag:cipher.getAuthTag().toString("base64"),data:data.toString("base64")}),
        {mode:0o600,flag:"wx"});
      renameSync(temporary,this.file);
      this.records=next;
    } finally {
      try {unlinkSync(temporary);} catch(e) {if(e.code!=="ENOENT") throw e;}
    }
  }
}

function recordToInput(record) {
  const {host,port,username,fingerprint,allowHost,privateKey}=record;
  return {host,port,username,fingerprint,allowHost,privateKey};
}
