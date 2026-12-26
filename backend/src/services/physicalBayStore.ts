import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { StoredServer } from "./secretStore.js";
import type { PhysicalBayLayout, PhysicalBayLayoutResponse } from "../types/api.js";

type Entry = { serverId:string; endpoint:string; layout:PhysicalBayLayout; revision:string };
type Store = { version:1; entries:Entry[] };
type Parsed = { revision:string|null; layout:PhysicalBayLayout };
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const blank=():PhysicalBayLayout=>({columns:1,bays:[]});
const endpoint=(server:StoredServer)=>createHash("sha256").update(JSON.stringify([server.id,server.baseUrl])).digest("hex");
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);

export function parsePhysicalBayUpdate(input:unknown):Parsed|null{
  if(!object(input)||!(input.revision===null||(typeof input.revision==="string"&&uuid.test(input.revision)))||!object(input.layout))return null;
  const {columns,bays}=input.layout;
  if(typeof columns!=="number"||!Number.isSafeInteger(columns)||columns<1||!Array.isArray(bays))return null;
  const ids=new Set<string>(),serials=new Set<string>();
  const rows:PhysicalBayLayout["bays"]=[];
  for(const bay of bays){
    if(!object(bay)||typeof bay.id!=="string"||!uuid.test(bay.id)||ids.has(bay.id)||
      typeof bay.label!=="string"||!bay.label.trim()||typeof bay.serial!=="string")return null;
    const serial=bay.serial.trim();
    if(serial&&serials.has(serial))return null;
    ids.add(bay.id);if(serial)serials.add(serial);
    rows.push({id:bay.id,label:bay.label.trim(),serial});
  }
  return {revision:input.revision,layout:{columns,bays:rows}};
}

/** Shared application metadata, kept separate from the credentials file so a
 * bay edit cannot overwrite unrelated settings. A single BFF process owns
 * this file; compare-and-swap updates serialize, and the durable rename never
 * exposes a partial document to concurrent readers. */
export class PhysicalBayStore{
  private tail:Promise<unknown>=Promise.resolve();
  constructor(private readonly file=path.resolve(process.cwd(),"data","physical-bays.json")){}
  private async read():Promise<Store>{
    let content:string;
    try{content=await fs.readFile(this.file,"utf8");}
    catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return {version:1,entries:[]};throw error;}
    const input:unknown=JSON.parse(content);
    if(!object(input)||input.version!==1||!Array.isArray(input.entries))throw Error("Invalid physical bay settings.");
    const entries:Entry[]=[],seen=new Set<string>();
    for(const entry of input.entries){
      if(!object(entry)||typeof entry.serverId!=="string"||typeof entry.endpoint!=="string"||
        !/^[0-9a-f]{64}$/.test(entry.endpoint)||seen.has(entry.serverId)||typeof entry.revision!=="string")
        throw Error("Invalid physical bay settings.");
      const parsed=parsePhysicalBayUpdate({revision:entry.revision,layout:entry.layout});
      if(!parsed||parsed.revision===null)throw Error("Invalid physical bay settings.");
      seen.add(entry.serverId);
      entries.push({serverId:entry.serverId,endpoint:entry.endpoint,revision:parsed.revision,layout:parsed.layout});
    }
    return {version:1,entries};
  }
  private async write(store:Store){
    const dir=path.dirname(this.file);
    await fs.mkdir(dir,{recursive:true});
    const temporary=path.join(dir,".physical-bays-"+randomUUID()+".tmp");
    try{
      const handle=await fs.open(temporary,"wx",0o600);
      try{await handle.writeFile(JSON.stringify(store),"utf8");await handle.sync();}finally{await handle.close();}
      await fs.rename(temporary,this.file);
      const directory=await fs.open(dir,"r");
      try{await directory.sync();}finally{await directory.close();}
    }finally{await fs.rm(temporary,{force:true});}
  }
  private snapshot(store:Store,server:StoredServer):PhysicalBayLayoutResponse{
    const entry=store.entries.find(e=>e.serverId===server.id&&e.endpoint===endpoint(server));
    return {serverId:server.id,revision:entry?.revision??null,layout:entry?.layout??blank()};
  }
  async get(server:StoredServer){return this.snapshot(await this.read(),server);}
  update(server:StoredServer,parsed:Parsed,stillAuthorized:()=>Promise<boolean>){
    const result=this.tail.then(async()=>{
      if(!await stillAuthorized())return {status:"changed"} as const;
      const store=await this.read(),current=this.snapshot(store,server);
      if(current.revision!==parsed.revision)return {status:"conflict",current} as const;
      const next={serverId:server.id,endpoint:endpoint(server),layout:parsed.layout,revision:randomUUID()};
      store.entries=store.entries.filter(entry=>entry.serverId!==server.id);store.entries.push(next);
      // Check again at the point of committing the saved profile metadata.
      if(!await stillAuthorized())return {status:"changed"} as const;
      await this.write(store);
      return {status:"saved",current:this.snapshot(store,server)} as const;
    });
    this.tail=result.catch(()=>undefined);
    return result;
  }
}
export const physicalBayStore=new PhysicalBayStore();
