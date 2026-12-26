import assert from "node:assert/strict";
import {mkdtemp,readFile,readdir,rm,stat,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {it} from "node:test";
import {PhysicalBayStore,parsePhysicalBayUpdate} from "./physicalBayStore.js";
import type {StoredServer} from "./secretStore.js";
const uuid1="00000000-0000-4000-8000-000000000001",uuid2="00000000-0000-4000-8000-000000000002";
const profile=(id:string,baseUrl="http://example.invalid"):StoredServer=>({id,baseUrl,name:id,apiKey:"synthetic",trustSelfSigned:false,scopes:[],createdAt:"",accentColor:"#000000"});
const layout=(label:string,serial="SERIAL-A")=>({columns:2,bays:[{id:uuid1,label,serial}]});
const parsed=(revision:string|null,label:string)=>parsePhysicalBayUpdate({revision,layout:layout(label)})!;
it("atomic server layout survives store recreation, concurrent edits and endpoint changes without credential data",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"physical-bays-")),file=path.join(dir,"physical-bays.json");
  try{
    const store=new PhysicalBayStore(file),a=profile("profile-a"),b=profile("profile-b");
    assert.equal((await store.get(a)).revision,null);
    const first=await store.update(a,parsed(null,"Bay 1"),async()=>true);assert.equal(first.status,"saved");
    if(first.status!=="saved")throw Error("fixture save failed");
    const copy=new PhysicalBayStore(file);
    assert.deepEqual(await copy.get(a),first.current);
    assert.equal((await copy.get(b)).revision,null);
    assert.equal((await copy.get({...a,baseUrl:"http://other.invalid"})).revision,null);
    assert.equal((await copy.get({...a,apiKey:"rotated"})).revision,first.current.revision);
    assert.equal((await stat(file)).mode&0o777,0o600);
    const concurrent=await Promise.all([
      copy.update(a,parsed(first.current.revision,"Bay 2"),async()=>true),
      copy.update(a,parsed(first.current.revision,"Bay 3"),async()=>true),
    ]);
    assert.deepEqual(concurrent.map(x=>x.status),["saved","conflict"]);
    assert.equal((await copy.get(a)).layout.bays[0].label,"Bay 2");
    assert.equal((await copy.update(b,parsed(null,"Other host"),async()=>true)).status,"saved");
    assert.equal((await copy.get(a)).layout.bays[0].label,"Bay 2");
    assert.equal((await copy.get(b)).layout.bays[0].label,"Other host");
    let checks=0;
    assert.equal((await copy.update(a,parsed((await copy.get(a)).revision,"Must not save"),async()=>++checks===1)).status,"changed");
    assert.equal((await copy.get(a)).layout.bays[0].label,"Bay 2");
    const raw=await readFile(file,"utf8");assert.ok(!raw.includes("synthetic"));assert.ok(!raw.includes("http://example.invalid"));
    assert.deepEqual(await readdir(dir),["physical-bays.json"]);
    await writeFile(file,"broken");
    await assert.rejects(copy.update(a,parsed(null,"Must not replace corrupt file"),async()=>true));
    assert.equal(await readFile(file,"utf8"),"broken");
  }finally{await rm(dir,{recursive:true,force:true});}
});
it("rejects duplicate serials or IDs, empty labels and invalid dimensions while allowing missing serials",()=>{
  const b={id:uuid1,label:"Bay",serial:"SERIAL-A"};
  for(const bays of [[b,{...b,id:uuid2}], [b,{...b,serial:"other"}],[{...b,label:" "}]]){
    assert.equal(parsePhysicalBayUpdate({revision:null,layout:{columns:1,bays}}),null);
  }
  assert.equal(parsePhysicalBayUpdate({revision:null,layout:{columns:0,bays:[b]}}),null);
  assert.deepEqual(parsePhysicalBayUpdate({revision:null,layout:{columns:3,bays:[{...b,serial:""},{...b,id:uuid2,serial:""}]}})?.layout.bays.map(x=>x.serial),["",""]);
});
