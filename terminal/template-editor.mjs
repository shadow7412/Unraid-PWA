import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { makeAdoptionDraft, planTemplatePatch, readTemplateView, templateEditorEligibility, validateTemplateRuntimeChanges } from "./templatePatch.js";
const hostProgram=readFileSync(new URL("./template-host.py",import.meta.url),"utf8");
const fixedCommand="python3 -c '"+hostProgram.replaceAll("'","'\\''")+"'";
const ID=/^[a-f0-9]{64}$/;
const MAX_BYTES=1024*1024;
const imageReference=/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/;
export function requestSchema(input){
  if(!input||typeof input!=="object"||Array.isArray(input)||!ID.test(input.id??""))throw Error("Invalid container identity");
  const allowedKeys=input.action==="folder-create"?["id","action","revision","name"]:input.action==="folder-load"?["id","action"]:input.action==="folder-save"?["id","action","revision","folderId"]:input.action==="load"?["id","action"]:input.action==="directories"?["id","action","value"]:input.action==="save"?["id","action","revision","templateRevision","changes"]:input.action==="update"?["id","action","revision","templateRevision"]:[];
  if(!allowedKeys.length||Object.keys(input).some(k=>!allowedKeys.includes(k)))throw Error("Invalid editor request");
  if(input.action==="folder-create"&&(!ID.test(input.revision??"")||typeof input.name!=="string"||!input.name.trim()||/[<>\x00-\x1f\x7f-\x9f]/.test(input.name.trim())))throw Error("Invalid folder name or revision");
  if(input.action==="folder-save"&&(!ID.test(input.revision??"")||!(input.folderId===null||typeof input.folderId==="string")))throw Error("Invalid folder membership revision");
  if(input.action==="directories"&&(typeof input.value!=="string"||!input.value.startsWith("/")||input.value.split("/").includes("..")||input.value.includes("\0")))throw Error("Invalid host path");
  if(input.action==="update"&&(!ID.test(input.revision??"")||!ID.test(input.templateRevision??"")))throw Error("Invalid update revision");
  if(input.action==="save"){
    if(!ID.test(input.revision??"")||!(input.templateRevision===null||ID.test(input.templateRevision??""))||!Array.isArray(input.changes))throw Error("Invalid editor revision");
    for(const c of input.changes){
      if(!c||typeof c!=="object"||Array.isArray(c))throw Error("Invalid configuration change");
      if(c.kind==="repository"){
        if(Object.keys(c).some(k=>!["kind","value"].includes(k))||typeof c.value!=="string"||!imageReference.test(c.value))throw Error("Invalid image reference");
        continue;
      }
      const keys=c.kind==="remove"?["kind","type","target","mode"]:c.kind==="set"?["kind","type","target","value","mode"]:c.kind==="add"?["kind","type","target","value","name","mode"]:[];
      if(!keys.length||Object.keys(c).some(k=>!keys.includes(k))||!["Port","Path","Variable","Label"].includes(c.type)||typeof c.target!=="string"||!c.target||c.target.includes("\0"))throw Error("Invalid configuration change");
      if(c.type==="Label"&&/^(?:net\.unraid\.docker\.|com\.docker\.compose\.)/.test(c.target))throw Error("Management labels are preserved");
      if(c.kind!=="set"&&!["Port","Path"].includes(c.type))throw Error("Only ports and paths may be added or removed");
      if(c.kind!=="remove"&&(typeof c.value!=="string"||c.value.includes("\0")))throw Error("Invalid configuration value");
      if(c.type==="Port"){
        const valid=v=>typeof v==="string"&&/^\d+$/.test(v)&&Number(v)>=1&&Number(v)<=65535;
        if(!valid(c.target)||String(Number(c.target))!==c.target||(c.kind!=="remove"&&!valid(c.value))||!["tcp","udp"].includes(c.mode))throw Error("Invalid port");
      }
      if(c.type!=="Port"&&c.kind!=="add"&&c.mode!==undefined)throw Error("Unexpected mode");
      if(c.type==="Path"){
        const valid=v=>typeof v==="string"&&v.startsWith("/")&&!/[\x00-\x1f:]/.test(v);
        if(!valid(c.target)||(c.kind!=="remove"&&!valid(c.value))||(c.kind==="add"&&!["ro","rw"].includes(c.mode)))throw Error("Invalid path");
      }
      if(c.kind==="add"&&(typeof c.name!=="string"||!c.name.trim()))throw Error("Invalid field name");
    }
  }
  return input;
}

export async function runHostEditor(profile,newClient,request){
  // The command is fixed at build time; caller fields travel only as JSON stdin.
  // Save is not aborted when the browser disconnects mid-transaction.
  const payload=Buffer.from(JSON.stringify(request));
  if(payload.length>MAX_BYTES)throw Error("Editor request too large");
  return new Promise((resolve,reject)=>{
    const client=newClient();let channel,done=false,size=0;const chunks=[];
    let timer;
    const finish=(value,error)=>{
      if(done)return;done=true;clearTimeout(timer);channel?.close();client.end();
      error?reject(error):resolve(value);
    };
    timer=setTimeout(()=>finish(null,Error("Editor connection unavailable")),profile.ssh.readyTimeout??15000);
    client.on("error",()=>finish(null,Error("Editor connection unavailable")));
    client.on("close",()=>finish(null,Error("Editor connection unavailable")));
    client.on("ready",()=>client.exec(fixedCommand,(error,stream)=>{
      if(done){stream?.close();return;}
      if(error){finish(null,Error("Editor unavailable"));return;}
      channel=stream;clearTimeout(timer);
      // Reads have a bounded timeout. A Save may legitimately pull a large
      // explicitly selected image; the host lock serializes it until completion.
      if(!["save","update"].includes(request.action))timer=setTimeout(()=>finish(null,Error("Editor read timed out")),15000);
      stream.on("data",chunk=>{
        size+=chunk.length;
        if(size>MAX_BYTES){finish(null,Error("Editor response too large"));return;}
        chunks.push(chunk);
      });
      stream.stderr?.on("data",()=>{}); // never surface host diagnostics containing private configuration
      stream.on("error",()=>finish(null,Error("Editor transport failed")));
      stream.on("close",code=>{
        if(code!==0){finish(null,Error("Editor host failed"));return;}
        try {finish(JSON.parse(Buffer.concat(chunks).toString()),null);}
        catch{finish(null,Error("Invalid editor response"))}
      });
      stream.end(payload);
    }));
    try{client.connect(profile.ssh)}catch{finish(null,Error("Editor connection unavailable"))}
  });
}
const empty=v=>v===null||v===undefined||v===false||v===0||v===""||(Array.isArray(v)&&v.length===0)||(typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===0);
const same=(a,b)=>JSON.stringify(a??null)===JSON.stringify(b??null);
function adoptionRuntime(old,image){
  const cfg=old.Config,host=old.HostConfig,unrepresented=[],extra=[];
  const knownConfig=new Set(["Hostname","Domainname","User","AttachStdin","AttachStdout","AttachStderr","ExposedPorts","Tty","OpenStdin","StdinOnce","Env","Cmd","Healthcheck","ArgsEscaped","Image","Volumes","WorkingDir","Entrypoint","OnBuild","Labels","StopSignal","StopTimeout","Shell","NetworkDisabled","MacAddress"]);
  for(const [k,v] of Object.entries(cfg))if(!knownConfig.has(k)&&!empty(v))unrepresented.push("Configuration: "+k);
  for(const key of ["User","WorkingDir","Entrypoint","Cmd","Healthcheck","Shell","StopSignal","Volumes","OnBuild","ArgsEscaped"])if(!same(cfg[key],image[key])&&!empty(cfg[key]))unrepresented.push("Custom "+key);
  for(const key of ["Tty","OpenStdin","StdinOnce","AttachStdin","AttachStdout","AttachStderr","NetworkDisabled","Domainname","MacAddress","StopTimeout"])if(!empty(cfg[key]))unrepresented.push("Custom "+key);
  if(cfg.Hostname&&cfg.Hostname!==old.Id.slice(0,12)){
    if(/^[A-Za-z0-9_.-]+$/.test(cfg.Hostname))extra.push("--hostname="+cfg.Hostname);else unrepresented.push("Custom hostname");
  }
  const network=host.NetworkMode==="default"?"bridge":host.NetworkMode;
  const endpoints=Object.values(old.NetworkSettings.Networks??{});
  if(network.startsWith("container:")||endpoints.length>1||endpoints.some(e=>e.Links?.length||e.IPAMConfig?.IPv4Address||e.IPAMConfig?.IPv6Address||e.DriverOpts&&Object.keys(e.DriverOpts).length))unrepresented.push("Advanced network attachments");
  const restart=host.RestartPolicy??{};
  if(restart.Name&&restart.Name!=="no"){
    if(["always","unless-stopped","on-failure"].includes(restart.Name))extra.push("--restart="+restart.Name+(restart.Name==="on-failure"&&restart.MaximumRetryCount?":"+restart.MaximumRetryCount:""));
    else unrepresented.push("Restart policy");
  }
  if(host.ReadonlyRootfs)extra.push("--read-only");
  for(const opt of host.SecurityOpt??[]){
    if(opt==="no-new-privileges"||opt==="no-new-privileges:true"||opt==="no-new-privileges=true")extra.push("--security-opt=no-new-privileges");
    else unrepresented.push("Security option");
  }
  for(const [k,flag] of [["CapAdd","cap-add"],["CapDrop","cap-drop"]])
    for(const cap of host[k]??[]){if(/^[A-Z0-9_]+$/.test(cap))extra.push("--"+flag+"="+cap);else unrepresented.push("Capability "+k)}
  for(const [k,flag] of [["Memory","memory"],["MemorySwap","memory-swap"],["MemoryReservation","memory-reservation"],["CpuShares","cpu-shares"],["PidsLimit","pids-limit"]])
    if(!empty(host[k])){if(Number.isSafeInteger(host[k]))extra.push("--"+flag+"="+host[k]);else unrepresented.push("Resource option "+k)}
  const handled=new Set(["NetworkMode","Binds","Mounts","PortBindings","RestartPolicy","ReadonlyRootfs","SecurityOpt","CapAdd","CapDrop","Memory","MemorySwap","MemoryReservation","CpuShares","PidsLimit","Privileged","Devices","ConsoleSize","MaskedPaths","ReadonlyPaths","LogConfig","ShmSize","CgroupnsMode","IpcMode","Runtime","Isolation","OomScoreAdj","AutoRemove","VolumesFrom","PublishAllPorts"]);
  for(const [k,v] of Object.entries(host))if(!handled.has(k)&&!empty(v))unrepresented.push("Host option: "+k);
  const knownMasks=new Set(["/proc/acpi","/proc/asound","/proc/interrupts","/proc/kcore","/proc/keys","/proc/latency_stats","/proc/timer_list","/proc/timer_stats","/proc/sched_debug","/proc/scsi","/sys/firmware","/sys/devices/virtual/powercap"]);
  const knownReadOnly=new Set(["/proc/bus","/proc/fs","/proc/irq","/proc/sys","/proc/sysrq-trigger"]);
  if((host.MaskedPaths??[]).some(p=>!knownMasks.has(p))||(host.ReadonlyPaths??[]).some(p=>!knownReadOnly.has(p)))unrepresented.push("Custom masked or read-only kernel paths");
  if(!host.Privileged&&Array.isArray(host.ReadonlyPaths)&&host.ReadonlyPaths.length!==knownReadOnly.size)unrepresented.push("Nondefault read-only kernel paths");
  if(host.Mounts?.length||host.PublishAllPorts||host.VolumesFrom?.length||host.AutoRemove)unrepresented.push("Advanced mounts or lifecycle");
  if(host.LogConfig?.Type&&host.LogConfig.Type!=="json-file"||host.LogConfig?.Config&&Object.keys(host.LogConfig.Config).length)unrepresented.push("Custom logging configuration");
  if(host.ShmSize&&host.ShmSize!==67108864)extra.push("--shm-size="+host.ShmSize);
  if(host.Runtime&&host.Runtime!=="runc")unrepresented.push("Custom runtime");
  if(host.IpcMode&&host.IpcMode!=="private"||host.CgroupnsMode&&host.CgroupnsMode!=="private")unrepresented.push("Custom namespace configuration");
  if(host.Isolation&&host.Isolation!=="default"||host.OomScoreAdj)unrepresented.push("Custom isolation or OOM policy");
  const ports=Object.entries(host.PortBindings??{}).flatMap(([key,values])=>{
    const [container,protocol]=key.split("/");
    if(!["tcp","udp"].includes(protocol)||!values?.length||values.some(p=>!p.HostPort||p.HostPort==="0")){unrepresented.push("Unsupported port publication");return [];}
    return values.map(p=>({container,host:p.HostPort,protocol,hostIp:p.HostIp}));
  });
  const knownExposed=new Set([...Object.keys(host.PortBindings??{}),...Object.keys(image.ExposedPorts??{})]);
  if(Object.keys(cfg.ExposedPorts??{}).some(p=>!knownExposed.has(p)))unrepresented.push("Custom exposed port without publication");
  const mounts=(old.Mounts??[]).map(m=>{
    if(m.Propagation&&m.Propagation!=="rprivate"||m.Mode&&!["rw","ro"].includes(m.Mode))unrepresented.push("Custom mount mode for "+m.Destination);
    return {source:m.Source,destination:m.Destination,readOnly:!m.RW,kind:m.Type};
  });
  const environment={};
  for(const pair of cfg.Env??[]){
    const eq=pair.indexOf("=");const key=pair.slice(0,eq);if(eq<1||key in environment){unrepresented.push("Ambiguous environment entry");continue;}environment[key]=pair.slice(eq+1);
  }
  const devices=(host.Devices??[]).map(d=>({source:d.PathOnHost,destination:d.PathInContainer,permissions:d.CgroupPermissions}));
  return {name:old.Name.replace(/^\//,""),repository:cfg.Image,network,labels:cfg.Labels??{},environment,ports,mounts,devices,unrepresented,extraParameters:extra.join(" "),privileged:host.Privileged===true};
}

function model(load){
  const old=load.old;
  const runtime=adoptionRuntime(old,load.image);
  const view=load.template!==null?readTemplateView(load.template):null;
  const capability=templateEditorEligibility({name:runtime.name,repository:runtime.repository,labels:runtime.labels,template:view,verifiedRuntimeMatch:view!==null});
  if(capability.action==="none")return {action:"none",reason:capability.reason};
  const staged=capability.action==="adopt"?makeAdoptionDraft(runtime):null;
  const actualView=view??staged.view;
  return {action:capability.action,view:actualView,xml:load.template??staged.xml,warnings:staged?.warnings??[],revision:load.revision,templateRevision:load.templateRevision};
}

function folderModel(raw){
  const folders=Object.entries(raw.folders);
  const explicit=folders.find(([,folder])=>folder.containers.some(n=>n.replace(/^\//,"")===raw.name));
  let automatic;
  try{
    const matches=runInNewContext("patterns.map(pattern=>{try{return !!pattern&&new RegExp(pattern).test(name)}catch{return false}})",
      {patterns:folders.map(([,folder])=>folder.regex),name:raw.name},{timeout:200});
    automatic=folders.find(([,folder],i)=>matches[i]||folder.name===raw.label);
  }catch{
    // A timed-out regex cannot prove that No folder really removes this group.
    return {revision:raw.revision,folders:folders.map(([id,f])=>({id,name:f.name})),folderId:explicit?.[0]??null,noFolderAllowed:false,reason:"Automatic folder rules could not be evaluated"};
  }
  return {revision:raw.revision,folders:folders.map(([id,f])=>({id,name:f.name})),folderId:explicit?.[0]??automatic?.[0]??null,
    noFolderAllowed:!automatic,...(automatic?{reason:"An automatic FolderView rule assigns this container; change that rule in Unraid to remove it from all folders."}:{})};
}

export async function handleTemplateEditor(input,profile,newClient,invoke=runHostEditor,stillAuthorized=()=>true){
  requestSchema(input);
  const call=payload=>invoke(profile,newClient,payload);
  if(input.action==="directories")return call(input);
  if(["folder-load","folder-save","folder-create"].includes(input.action)){
    const loaded=await call({action:"folder-load",id:input.id});
    if(!loaded?.ok)return loaded;
    const current=folderModel(loaded.result);
    if(input.action==="folder-load")return {ok:true,result:current};
    if(current.revision!==input.revision)return {ok:false,error:"Folder membership changed; reload"};
    if(input.action==="folder-save"){
      if(input.folderId===null&&!current.noFolderAllowed)return {ok:false,error:current.reason};
      if(input.folderId!==null&&!current.folders.some(f=>f.id===input.folderId))return {ok:false,error:"Folder no longer exists"};
    }
    if(!await stillAuthorized())throw Error("Folder authorization changed");
    const saved=await call(input);
    if(!saved?.ok)return saved;
    return {ok:true,result:{...folderModel(saved.result),folderMetadata:saved.result.folders}};
  }
  const loaded=await call({action:"load",id:input.id});
  if(!loaded?.ok)return {ok:false,error:loaded?.error??"Editor unavailable"};
  const current=model(loaded.result);
  if(current.action==="none")return {ok:false,error:current.reason};
  if(input.action==="load"){
    // Explicit projection: never forward private XML, inspect, credentials or
    // unknown host data to the browser.
    const {action,view,warnings,revision,templateRevision}=current;
    const targetSuggestions=Object.keys(loaded.result.image?.Volumes??{}).filter(p=>p.startsWith("/")&&!/[\x00-\x1f:]/.test(p));
    return {ok:true,result:{action,view,warnings,revision,templateRevision,targetSuggestions,canUpdate:action==="edit"&&loaded.result.updateAvailable===true}};
  }
  if(current.revision!==input.revision||current.templateRevision!==input.templateRevision)throw Error("Container or template changed; reopen editor");
  if(input.action==="update"){
    if(current.action!=="edit"||loaded.result.updateAvailable!==true)return {ok:false,error:"Update availability changed; refresh Docker"};
    if(!await stillAuthorized())throw Error("Editor authorization changed");
    return call({action:"update",id:input.id,revision:current.revision,templateRevision:current.templateRevision});
  }
  if(current.warnings.length)throw Error("Resolve unsupported existing configuration in native Unraid before adoption");
  const currentRows=current.view.rows;
  for(const change of input.changes){
    if(change.kind==="repository")continue;
    if(change.kind==="add")continue;
    const match=currentRows.find(r=>r.type===change.type&&r.target===change.target&&(change.type!=="Port"||(r.mode||"tcp")===change.mode));
    if(!match?.editable)throw Error("Configuration field is unavailable or preserved");
  }
  validateTemplateRuntimeChanges(current.xml,adoptionRuntime(loaded.result.old,loaded.result.image),input.changes);
  const plan=planTemplatePatch(current.xml,input.changes,current.view.revision);
  if(current.action==="edit"&&!plan.diff.length)return {ok:true,result:{status:"unchanged",containerId:input.id}};
  if(!await stillAuthorized())throw Error("Editor authorization changed");
  return call({action:"save",id:input.id,revision:current.revision,templateRevision:current.templateRevision,
    xml:plan.xml,changes:input.changes,adopt:current.action==="adopt"});
}
