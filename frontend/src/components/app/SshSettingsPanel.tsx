import { useEffect, useState } from "react";
import type { ServerRecord } from "../../types";
import { getSshSettings, removeSshSettings, saveSshSettings, type SshSettings } from "../../lib/directTerminal";

export function SshSettingsPanel({server,onChanged}:{server:ServerRecord;onChanged:()=>void}){
  const [open,setOpen]=useState(false);
  const [settings,setSettings]=useState<SshSettings|null>(null);
  const [host,setHost]=useState(()=>{try{return new URL(server.baseUrl).hostname.replace(/^\[|\]$/g,"");}catch{return "";}});
  const [port,setPort]=useState("22");
  const [username,setUsername]=useState("");
  const [fingerprint,setFingerprint]=useState("");
  const [privateKey,setPrivateKey]=useState("");
  const [allowHost,setAllowHost]=useState(true);
  const [pending,setPending]=useState(false);
  const [message,setMessage]=useState("");
  const [error,setError]=useState(false);
  const apply=(value:SshSettings)=>{
    setSettings(value);
    if(value.configured){
      setHost(value.host);setPort(String(value.port));setUsername(value.username);
      setFingerprint(value.fingerprint);setAllowHost(value.allowHost);
    }
  };
  useEffect(()=>{
    if(!open){setPrivateKey("");setMessage("");return;}
    const controller=new AbortController();
    setSettings(null);setPending(true);
    getSshSettings(server.id,controller.signal).then(value=>{
      if(!controller.signal.aborted)apply(value);
    }).catch(()=>{
      if(!controller.signal.aborted){setError(true);setMessage("Terminal service unavailable or access denied.");}
    }).finally(()=>{if(!controller.signal.aborted)setPending(false);});
    return ()=>controller.abort();
  },[open,server.id]);
  const configured=settings?.configured===true;
  const changeIdentity=configured&&(settings.host!==host||settings.port!==Number(port)||settings.username!==username||settings.fingerprint!==fingerprint);
  const save=async()=>{
    if(!settings||pending)return;
    setPending(true);setMessage("");setError(false);
    const submittedKey=privateKey.trim();
    setPrivateKey(""); // Never display the stored key again.
    try{
      const value=await saveSshSettings(server.id,{host:host.trim(),port:Number(port),username:username.trim(),
        fingerprint:fingerprint.trim(),allowHost,...(submittedKey?{privateKey:submittedKey}:{})});
      apply(value);setMessage("SSH terminal settings saved.");onChanged();
    }catch(e){setError(true);setMessage(e instanceof Error?e.message:"Unable to save terminal settings.");}
    finally{setPending(false);}
  };
  const remove=async()=>{
    if(pending)return;
    setPending(true);setMessage("");setError(false);
    try{
      apply(await removeSshSettings(server.id));setPrivateKey("");setMessage("SSH key removed. Terminal sessions closed.");onChanged();
    }catch(e){setError(true);setMessage(e instanceof Error?e.message:"Unable to remove SSH key.");}
    finally{setPending(false);}
  };
  return <details className="ssh-settings" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>SSH terminal settings {configured?"(configured)":""}</summary>
    {open&&<>
      <p>Optional. Dedicated SSH access is restricted to the authenticated owner. Stored keys cannot be read back.</p>
      {settings&&<div className="ssh-settings-fields">
        <label>SSH host <input value={host} onChange={e=>setHost(e.target.value)} disabled={pending} placeholder="Hostname or IP address"/></label>
        <label>SSH port <input type="number" value={port} onChange={e=>setPort(e.target.value)} min="1" max="65535" disabled={pending}/></label>
        <label>SSH username <input value={username} onChange={e=>setUsername(e.target.value)} disabled={pending} autoComplete="off"/></label>
        <label>SSH host fingerprint <input value={fingerprint} onChange={e=>setFingerprint(e.target.value)} disabled={pending} placeholder="SHA256:…"/></label>
        <label>Dedicated SSH private key
          <textarea className="ssh-key-input" value={privateKey} onChange={e=>setPrivateKey(e.target.value)} disabled={pending}
            rows={3} autoComplete="off" spellCheck={false} placeholder={configured&&!changeIdentity?"Key is stored; leave blank to keep it":"Paste the dedicated private key"}/>
        </label>
        <small>Changing the SSH host, user, port or fingerprint requires re-entering the key. Verify the host fingerprint independently.</small>
        <label className="checkbox-label"><input type="checkbox" checked={allowHost} disabled={pending} onChange={e=>setAllowHost(e.target.checked)}/> Enable privileged host shell</label>
        <div className="actions">
          <button type="button" disabled={pending||(!configured||changeIdentity)&&!privateKey.trim()||!host.trim()||!username.trim()||!fingerprint.trim()} onClick={()=>void save()}>Save SSH settings</button>
          {configured&&<button type="button" className="secondary" disabled={pending} onClick={()=>void remove()}>Remove SSH key</button>}
        </div>
      </div>}
      {pending&&<small role="status">Checking terminal settings…</small>}
      {message&&<p role={error?"alert":"status"}>{message}</p>}
    </>}
  </details>;
}
