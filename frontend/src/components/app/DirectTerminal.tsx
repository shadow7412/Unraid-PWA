import { ExternalLink, Terminal as TerminalIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {usePwaReloadBlock} from "../../lib/pwaUpdates";
import { disableTerminalCorrections, terminalModifiedInput, type TerminalModifiers } from "../../lib/terminalInput";
import {containerToolUrl,ordinaryClick,type Shell} from "../../lib/containerTool";
import type { ServerRecord } from "../../types";
import { containerDigest, terminalAvailability, terminalSocketUrl, verifyTerminalTarget, type TerminalTarget } from "../../lib/directTerminal";

export function DirectTerminal({ server, target, enabled, standalone=false, initialShell }: {
  server: ServerRecord | null;
  target: TerminalTarget;
  enabled: boolean;
  standalone?:boolean;
  initialShell?:Shell;
}) {
  const [available, setAvailable] = useState(false);
  const [checking, setChecking] = useState(true);
  const [opening, setOpening] = useState(false);
  const [connected, setConnected] = useState(false);
  const [message, setMessage] = useState("");
  const [shell, setShell] = useState<Shell>("sh");
  const [socketUrl, setSocketUrl] = useState<string | null>(null);
  usePwaReloadBlock(opening||socketUrl!==null);
  const terminalRef = useRef<HTMLDivElement>(null);
  const [modifiers, setModifiers] = useState<TerminalModifiers>({ctrl:false,alt:false});
  const modifierRef = useRef(modifiers);
  const sendKey = useRef<(key: string) => void>(()=>{});
  const focusInput = () => terminalRef.current?.querySelector("textarea")?.focus();
  const setModifier = (next: TerminalModifiers) => {
    modifierRef.current = next;
    setModifiers(next);
  };
  const pending = useRef<AbortController | null>(null);
  const container = target.type === "container" ? target.container : null;
  const valid = !container || (container.status === "running" && !!containerDigest(container.id));
  const scope = server?.id + "|" + server?.baseUrl + "|" + container?.id + "|" + container?.name + "|" + container?.status;
  const latest = useRef({scope, enabled});
  latest.current = {scope, enabled};

  useEffect(() => {
    const controller = new AbortController();
    pending.current?.abort();
    setSocketUrl(null);
    setConnected(false);
    setOpening(false);
    setMessage("");
    setAvailable(false);
    if (!server || !enabled || !valid) { setChecking(false); return; }
    setChecking(true);
    terminalAvailability(server, controller.signal).then(result => {
      if (!controller.signal.aborted) setAvailable(result[target.type]);
    }).catch(() => {}).finally(() => {
      if (!controller.signal.aborted) setChecking(false);
    });
    return () => { controller.abort(); pending.current?.abort(); };
  }, [scope, enabled, valid, target.type]);

  async function open(chosenShell:Shell = "sh") {
    if (!server || !enabled || !valid || !available || opening || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setOpening(true);
    setShell(chosenShell);
    setMessage("");
    try {
      await verifyTerminalTarget(server, target, controller.signal);
      const current = await terminalAvailability(server, controller.signal);
      if (!current[target.type]) throw new Error("Terminal permission changed");
      if (!controller.signal.aborted && latest.current.scope === scope && latest.current.enabled) {
        setSocketUrl(terminalSocketUrl(server, target, chosenShell));
      }
    } catch {
      if (!controller.signal.aborted) setMessage("Cannot open terminal. Check your session, server, or container state.");
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setOpening(false);
    }
  }

  // Entering the host tab is the owner's explicit request to open its shell.
  // Keep the same fresh identity/authorization checks; never reconnect after an
  // error until the owner leaves and re-enters the tab.
  useEffect(() => {
    if ((target.type === "host" || (standalone && initialShell)) && enabled && valid && available && !opening && !socketUrl) void open(initialShell);
  }, [scope, enabled, valid, available, target.type, standalone, initialShell]);

  useEffect(() => {
    if (!socketUrl || !terminalRef.current) return;
    let disposed = false;
    let clean = () => {};
    setConnected(false);
    setMessage("Connecting…");
    setModifier({ctrl:false,alt:false});
    // Terminal emulator is only loaded when requested; other tabs stay light.
    void Promise.all([
      import("@xterm/xterm"), import("@xterm/addon-fit"), import("@xterm/xterm/css/xterm.css"),
    ]).then(([{Terminal}, {FitAddon}]) => {
      if (disposed || !terminalRef.current) return;
      const terminal = new Terminal({fontSize: 13, theme: {background: "#08080d", foreground: "#f5f3ff"}, convertEol: false});
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(terminalRef.current);
      const disposeCorrections = terminal.textarea ? disableTerminalCorrections(terminalRef.current, terminal.textarea) : () => {};
      fit.fit();
      const ws = new WebSocket(socketUrl);
      ws.binaryType = "arraybuffer";
      let ready = false;
      const resize = () => {
        fit.fit();
        if (ready && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:"resize",rows:terminal.rows,cols:terminal.cols}));
      };
      const observer = new ResizeObserver(resize);
      observer.observe(terminalRef.current);
      const write = (data: Uint8Array) => {
        if (!ready || ws.readyState !== WebSocket.OPEN) return;
        // The wire protocol limits individual frames, not total input.
        for (let offset = 0; offset < data.length; offset += 16384) ws.send(data.slice(offset, offset + 16384));
      };
      const input = terminal.onData(value => {
        const active = modifierRef.current;
        if (!ready || !value) return;
        if (active.ctrl || active.alt) setModifier({ctrl:false,alt:false});
        write(new TextEncoder().encode(terminalModifiedInput(value,active)));
      });
      sendKey.current = key => {
        if (!ready) return;
        const arrow: Record<string,string> = {ArrowUp:"A",ArrowDown:"B",ArrowRight:"C",ArrowLeft:"D"};
        const value = arrow[key] ? `\x1b${terminal.modes.applicationCursorKeysMode ? "O" : "["}${arrow[key]}` : key;
        terminal.input(value,true);
        terminal.focus();
      };
      const binary = terminal.onBinary(value => write(Uint8Array.from(value, ch=>ch.charCodeAt(0))));
      ws.onmessage = event => {
        if (disposed) return;
        if (typeof event.data === "string") {
          try {
            if (JSON.parse(event.data).type === "ready") {
              ready = true;
              setConnected(true);
              setMessage("");
              resize();
              terminal.focus();
            }
          } catch { ws.close(); }
        } else terminal.write(new Uint8Array(event.data as ArrayBuffer));
      };
      ws.onerror = () => { if (!disposed) setMessage("Terminal connection failed."); };
      ws.onclose = event => {
        if (!disposed) {
          ready = false;
          setModifier({ctrl:false,alt:false});
          setConnected(false);
          setMessage(event.reason || "Terminal disconnected.");
        }
      };
      clean = () => {
        ready = false;
        sendKey.current = ()=>{};
        disposeCorrections();
        observer.disconnect(); input.dispose(); binary.dispose();
        ws.close(); terminal.dispose();
      };
    }).catch(() => { if (!disposed) setMessage("Could not load the terminal."); });
    return () => { disposed = true; clean(); };
  }, [socketUrl]);

  return <section className={`native-terminal-handoff direct-terminal${container ? "" : " host-terminal"}${standalone ? " standalone-terminal" : ""}`}>
    {container && <>
      <h3><TerminalIcon size={18} aria-hidden="true"/>Container console</h3>

    </>}
    {!enabled && <small role="status">Unavailable while offline or read-only.</small>}
    {!valid && <small role="status">Console requires a running container and its full ID.</small>}
    {enabled && valid && checking && <small role="status">Checking terminal access…</small>}
    {enabled && valid && !checking && !available && <small role="status">Terminal service not configured for this server or access denied.</small>}
    {!socketUrl ? (container ?
      <div className="container-tool-actions">{(["sh","bash"] as const).map(option => {
        const className = "container-tool-button"+(option==="sh"?"":" secondary");
        if(!available || !enabled || !valid || opening || !server) return <button key={option} className={className} disabled>{opening&&option===shell?"Verifying…":option}</button>;
        if(standalone) return <button key={option} className={className} onClick={()=>void open(option)}>{option}</button>;
        return <a key={option} className={className} href={containerToolUrl(server.id,container.id,"console",option)}
          target="_blank" rel="noopener noreferrer" onClick={event=>{if(ordinaryClick(event)){event.preventDefault();void open(option);}}}>{option}</a>;
      })}</div> :
      opening && <small role="status">Verifying terminal access…</small>) :
      <>
        <div ref={terminalRef} className="direct-terminal-screen" aria-label="Interactive terminal"/>
        {connected && <div className="terminal-keybar" role="group" aria-label="Touch terminal keys"
          onPointerDown={event=>event.preventDefault()}>
          <button type="button" onClick={()=>sendKey.current("\x1b")}>Esc</button>
          <button type="button" onClick={()=>sendKey.current("\t")}>Tab</button>
          <button type="button" aria-pressed={modifiers.ctrl} onClick={()=>{setModifier({...modifierRef.current,ctrl:!modifierRef.current.ctrl});focusInput();}}>Ctrl</button>
          <button type="button" aria-pressed={modifiers.alt} onClick={()=>{setModifier({...modifierRef.current,alt:!modifierRef.current.alt});focusInput();}}>Alt</button>
          {[["ArrowLeft","←"],["ArrowDown","↓"],["ArrowUp","↑"],["ArrowRight","→"]].map(([name,label])=>
            <button key={name} type="button" aria-label={name.replace("Arrow","Arrow ")} onClick={()=>sendKey.current(name)}>{label}</button>)}
        </div>}
        {container && <div className="container-tool-actions">
          <button type="button" onClick={() => setSocketUrl(null)}>{connected ? "Disconnect" : "Close terminal"}</button>
          {!standalone && server && <a className="container-tool-button secondary" href={containerToolUrl(server.id,container.id,"console",shell)}
            target="_blank" rel="noopener noreferrer" onClick={event=>{if(ordinaryClick(event))setSocketUrl(null);}}><ExternalLink size={16}/>Pop out</a>}
        </div>}
      </>
    }
    {message && <p role={message==="Connecting…"?"status":"alert"}>{message}</p>}
  </section>;
}
