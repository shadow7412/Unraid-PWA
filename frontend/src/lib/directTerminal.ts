import { callApi } from "../api";
import type { DockerData, ServerRecord } from "../types";

type ContainerIdentity = Pick<DockerData["containers"][number], "id" | "name" | "status">;
export type TerminalTarget = { type: "host" } | { type: "container"; container: ContainerIdentity };
export type TerminalAvailability = { host: boolean; container: boolean };
type CurrentStatus = { configured: boolean; id?: string; baseUrl?: string; canWrite?: boolean };

export function containerDigest(id: string): string | null {
  // Unraid's GraphQL IDs may be server-prefixed; the broker receives only the full immutable ID.
  const match = id.match(/^(?:[A-Za-z0-9_.:-]+:)?([a-f0-9]{64})$/);
  return match?.[1] ?? null;
}

export async function terminalAvailability(server: ServerRecord, signal: AbortSignal): Promise<TerminalAvailability> {
  const response = await fetch("/terminal-api/status?" + new URLSearchParams({server: server.id}), {
    credentials: "same-origin", cache: "no-store", redirect: "error",
    signal:AbortSignal.any([signal,AbortSignal.timeout(10000)]),
  });
  if(response.status===401||response.status===403)return {host:false,container:false};
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) throw new Error("Terminal service unavailable");
  const data = await response.json() as Partial<TerminalAvailability>;
  return {host: data.host === true, container: data.container === true};
}

export async function verifyTerminalTarget(server: ServerRecord, target: TerminalTarget, signal: AbortSignal): Promise<void> {
  const opts = {cache: "no-store", redirect: "error", signal} as const;
  const status = await callApi<CurrentStatus>("/api/servers/status?terminalCheck=1", opts);
  if (!status.configured || status.id !== server.id || status.baseUrl !== server.baseUrl || status.canWrite !== true) {
    throw new Error("Server or access changed. Reopen this view and try again.");
  }
  if (target.type === "container") {
    const {container} = target;
    if (!containerDigest(container.id) || container.status !== "running") throw new Error("Selected container is not running");
    const fresh = await callApi<DockerData>("/api/docker?terminalCheck=1", opts);
    const exact = fresh.containers.filter(item => item.id === container.id && item.name === container.name);
    if (fresh.serverId !== server.id || exact.length !== 1 || exact[0].status !== "running") {
      throw new Error("Container identity or state changed. Reopen its details.");
    }
  }
}

export function terminalSocketUrl(server: ServerRecord, target: TerminalTarget, shell: "sh" | "bash"): string {
  const url = new URL("/terminal-api/ws", window.location.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("server", server.id);
  url.searchParams.set("target", target.type);
  if (target.type === "container") {
    const id = containerDigest(target.container.id);
    if (!id) throw new Error("Container ID unavailable");
    url.searchParams.set("id", id);
    url.searchParams.set("shell", shell);
  }
  return url.href;
}

export type SshSettings = {configured:false} | {
  configured:true; host:string;port:number;username:string;fingerprint:string;allowHost:boolean;
};
export type SshSettingsInput = Omit<Extract<SshSettings,{configured:true}>,"configured"> & {privateKey?:string};
async function sshSettingsRequest(id:string, method:"GET"|"PUT"|"DELETE", input?:SshSettingsInput, signal?:AbortSignal):Promise<SshSettings>{
  const response = await fetch("/terminal-api/settings?" + new URLSearchParams({server:id}),{
    method,credentials:"same-origin",cache:"no-store",redirect:"error",signal,
    headers:method==="GET"?{}:{"x-terminal-settings":"1","content-type":"application/json"},
    ...(input?{body:JSON.stringify(input)}:{}),
  });
  if(!response.headers.get("content-type")?.includes("application/json"))throw new Error("Terminal settings service unavailable");
  const result=await response.json();
  if(!response.ok)throw new Error(typeof result.error==="string"?result.error:"Unable to update terminal settings");
  return result as SshSettings;
}
export const getSshSettings=(id:string,signal?:AbortSignal)=>sshSettingsRequest(id,"GET",undefined,signal);
export const saveSshSettings=(id:string,input:SshSettingsInput)=>sshSettingsRequest(id,"PUT",input);
export const removeSshSettings=(id:string)=>sshSettingsRequest(id,"DELETE");
