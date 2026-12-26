import type { NativeDashboard, Overview, OverviewSnapshot } from "../types";

// A progressive response describes independent native samples, not a new
// complete dashboard. In particular, after a BFF restart its unsampled fields
// contain placeholders. Do not discard a sample solely because its successor
// has not arrived yet. The polling hook resets this state on profile changes.
const topLevelFields: Record<string, (keyof Overview)[]> = {
  identity: ["serverName", "unraidVersion", "licenseType"],
  totals: ["cpuPercent", "memoryPercent", "memoryUsed", "memoryTotal", "memoryAvailable", "memoryCache", "memoryFree"],
  storage: ["arrayState", "arrayUsagePercent", "arrayUsed", "arrayFree", "arrayTotal", "parity", "lastParityCheck"],
  hardware: ["cpuModel", "cpuCores", "cpuThreads", "cpuSpeedGhz", "kernelVersion", "osDistro", "osType", "hostname", "motherboard"],
  uptime: ["uptime","serverTime"],
  network: ["accessUrls"],
  notifications: ["notifications", "unreadNotifications"],
  power: ["ups"],
  docker: ["dockerSummary"],
  vms: ["vmSummary"],
};
const availabilityFields: Record<string, (keyof NonNullable<Overview["availability"]>)[]> = {
  totals: ["cpu", "memory"],
  network: ["accessUrls"],
  notifications: ["notifications"],
  power: ["power"],
};

export function mergeOverviewSnapshot(previous: Overview | null, snapshot: OverviewSnapshot): Overview {
  const next: Overview = { ...snapshot.overview, sections: {} };
  const retained = new Set<string>();
  const keys = new Set([...Object.keys(previous?.sections ?? {}), ...Object.keys(snapshot.sections)]);
  for (const key of keys) {
    const old = previous?.sections?.[key];
    const current = snapshot.sections[key];
    const sampled = snapshot.overview != null && current?.updatedAt != null;
    if (old?.updatedAt != null && (!sampled || (current.state !== "ready" && current.updatedAt! <= old.updatedAt))) {
      next.sections![key] = { ...old, state: "stale" };
      retained.add(key);
    } else if (current) {
      next.sections![key] = sampled ? current : { updatedAt: null, state: current.state === "loading" ? "loading" : "unavailable" };
    }
  }

  if (!previous || retained.size === 0) return next;
  for (const key of retained) {
    // Copy even explicitly unavailable fields from the retained sample; never
    // accidentally substitute an unsampled numeric/string placeholder.
    for (const field of topLevelFields[key] ?? []) Object.assign(next, { [field]: previous[field] });
    if(key==="hardware"&&!keys.has("uptime")){next.uptime=previous.uptime;next.serverTime=previous.serverTime;}
    for (const flag of availabilityFields[key] ?? []) {
      next.availability = { ...next.availability, [flag]: previous.availability?.[flag] };
    }
  }

  const oldNative=previous.dashboard,native=next.dashboard;
  const keyFor=(detail:string)=>keys.has(detail)?detail:"hardware";
  const source=(part:string)=>retained.has(part)?oldNative:native;
  if(["hardware","cores","users","board","case","interfaces","gpu","package"].some(key=>retained.has(key))){
    const hardware=source("hardware"),board=source(keyFor("board")),packages=source(keyFor("package"));
    const cores=source("cores"),users=source("users");
    if(hardware||board||packages||cores||users){
      // The new backend samples these independently. Older snapshots carry
      // every native field in hardware, so use that fallback only when the
      // corresponding optional section does not exist.
      next.dashboard={
        ...hardware,board:board?.board,system:board?.system,
        caseImage:source(keyFor("case"))?.caseImage,interfaces:source(keyFor("interfaces"))?.interfaces,
        gpu:source(keyFor("gpu"))?.gpu,apiIdentity:users?.apiIdentity,
        cpu:board?.cpu||packages?.cpu||cores?.cpu?{
          ...board?.cpu,logicalLoads:cores?.cpu?.logicalLoads,
          packagePowerW:packages?.cpu?.packagePowerW,packageTempC:packages?.cpu?.packageTempC,
        }:undefined,
      } as NativeDashboard;
    }
  }
  return next;
}
