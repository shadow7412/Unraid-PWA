import { callApi } from "../api";
import type { DockerData, ServerRecord } from "../types";

type ContainerIdentity = Pick<DockerData["containers"][number], "id" | "name" | "status">;
export type TerminalTarget = { type: "host" } | { type: "container"; container: ContainerIdentity };
type CurrentStatus = { configured: boolean; id?: string; baseUrl?: string; canWrite?: boolean };

const statusPath = "/api/servers/status?nativeHandoff=1";
const dockerPath = "/api/docker?nativeHandoff=1";

/**
 * Native pages run on the configured Unraid HTTPS origin, not the PWA origin.
 * Never infer a route from a container URL, upgrade HTTP by guessing the port,
 * forward credentials, or navigate to a backend-only loopback address.
 */
export function nativeTerminalOrigin(raw: string, appOrigin: string): string | null {
  try {
    const url = new URL(raw);
    const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    if (url.protocol !== "https:" || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash || url.origin === appOrigin ||
        hostname === "localhost" || hostname.endsWith(".localhost") ||
        hostname === "[::1]" || hostname === "[::]" ||
        hostname === "0.0.0.0" || hostname.startsWith("127.")) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function validNativeContainerName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name);
}

export async function verifyNativeTerminalHandoff(
  server: ServerRecord, target: TerminalTarget, appOrigin: string, signal: AbortSignal,
): Promise<string> {
  const expectedOrigin = nativeTerminalOrigin(server.baseUrl, appOrigin);
  if (!expectedOrigin) throw new Error("Configured Unraid address is not a separate browser-accessible HTTPS origin.");
  const opts = { cache: "no-store", redirect: "error", signal } as const;
  const status = await callApi<CurrentStatus>(statusPath, opts);
  if (!status.configured || status.id !== server.id || !status.baseUrl ||
      nativeTerminalOrigin(status.baseUrl, appOrigin) !== expectedOrigin ||
      status.canWrite !== true) {
    throw new Error("Server or access changed. Reopen this view and try again.");
  }
  if (target.type === "container") {
    const {container} = target;
    if (!validNativeContainerName(container.name) || container.status !== "running") {
      throw new Error("The selected container is not a valid running native console target.");
    }
    const fresh = await callApi<DockerData>(dockerPath, opts);
    const exact = fresh.containers.filter(item => item.id === container.id && item.name === container.name);
    const unique = fresh.containers.filter(item => item.name === container.name);
    if (fresh.serverId !== server.id || exact.length !== 1 || unique.length !== 1 ||
        exact[0].status !== "running") {
      throw new Error("Container identity or running state changed. Reopen its details.");
    }
  }
  // Do not interpolate names, IDs, shell commands, tokens, or return URLs.
  return new URL(target.type === "host" ? "/Terminal" : "/Docker", expectedOrigin).href;
}
