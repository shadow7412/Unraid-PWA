import { ExternalLink, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { nativeTerminalOrigin, validNativeContainerName, verifyNativeTerminalHandoff, type TerminalTarget } from "../../lib/nativeTerminal";
import type { ServerRecord } from "../../types";

export function NativeTerminalHandoff({ server, target, enabled }: {
  server: ServerRecord | null;
  target: TerminalTarget;
  enabled: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const controller = useRef<AbortController | null>(null);
  const latest = useRef({server, target, enabled});
  latest.current = {server, target, enabled};
  const container = target.type === "container" ? target.container : null;
  const origin = server ? nativeTerminalOrigin(server.baseUrl, window.location.origin) : null;
  const valid = !container || (container.status === "running" && validNativeContainerName(container.name));
  const available = Boolean(enabled && origin && valid);
  const scope = server?.id + "|" + server?.baseUrl + "|" + container?.id + "|" + container?.name + "|" + container?.status;

  useEffect(() => {
    setBusy(false);
    setMessage("");
    return () => controller.current?.abort();
  }, [scope, enabled]);

  async function openNative() {
    if (!server || !available || busy || controller.current) return;
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    setMessage("");
    try {
      const destination = await verifyNativeTerminalHandoff(server, target, window.location.origin, current.signal);
      if (current.signal.aborted || !latest.current.enabled ||
          latest.current.server?.id !== server.id || latest.current.server?.baseUrl !== server.baseUrl) return;
      // Navigate only after a fresh authorization and identity check. Using an
      // ordinary top-level navigation leaves native browser authentication in
      // control; no frame, WebSocket proxy or opener/credential bridge.
      const link = document.createElement("a");
      link.href = destination;
      link.rel = "noreferrer";
      link.target = "_self";
      link.click();
    } catch {
      if (!current.signal.aborted) setMessage("Could not verify the current server/access or container. Reconnect or sign in and try again.");
    } finally {
      if (controller.current === current) controller.current = null;
      if (!current.signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="native-terminal-handoff">
      <h3><Terminal size={18} aria-hidden="true" />{container ? "Container console" : "Host terminal"}</h3>
      {container ? (
        <p>Open native Docker and choose <strong>{container.name}</strong> → Console. Verify the exact name before opening its shell.</p>
      ) : (
        <p>Open Unraid's native terminal. This is a privileged host shell.</p>
      )}
      <small>Native Unraid sign-in and permissions still apply. No shell session is passed to this app. Close the native console and sign out there when finished.</small>
      {origin && <small className="native-terminal-origin">Destination: {origin}</small>}
      {!origin && <p role="status">A separate HTTPS address for native Unraid is required. We won't guess one or send you to an insecure or backend-only address.</p>}
      {!enabled && <p role="status">Unavailable while offline, read-only or the current server cannot be verified.</p>}
      {!valid && <p role="status">Console requires a running container with a valid native name.</p>}
      {message && <p role="alert">{message}</p>}
      <button type="button" className="native-terminal-button" disabled={!available || busy} onClick={() => void openNative()}>
        <ExternalLink size={16} aria-hidden="true" />{busy ? "Verifying…" : container ? "Open native Docker for console" : "Open native host terminal"}
      </button>
      {!container && <small>If the native terminal popup is blocked, use its Open Terminal button.</small>}
    </section>
  );
}
