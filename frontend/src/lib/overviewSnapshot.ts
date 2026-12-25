import type { NativeDashboard, Overview, OverviewSnapshot } from "../types";

// A progressive response describes independent native samples, not a new
// complete dashboard. In particular, after a BFF restart its unsampled fields
// contain placeholders. Do not discard a sample solely because its successor
// has not arrived yet. The polling hook resets this state on profile changes.
const topLevelFields: Record<string, (keyof Overview)[]> = {
  identity: ["serverName", "unraidVersion", "licenseType"],
  totals: ["cpuPercent", "memoryPercent", "memoryUsed", "memoryTotal", "memoryAvailable", "memoryCache", "memoryFree"],
  storage: ["arrayState", "arrayUsagePercent", "arrayUsed", "arrayFree", "arrayTotal", "parity", "lastParityCheck"],
  hardware: ["cpuModel", "cpuCores", "cpuThreads", "cpuSpeedGhz", "kernelVersion", "osDistro", "osType", "hostname", "motherboard", "uptime", "serverTime"],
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
    for (const flag of availabilityFields[key] ?? []) {
      next.availability = { ...next.availability, [flag]: previous.availability?.[flag] };
    }
  }

  const oldNative = previous.dashboard;
  const native = next.dashboard;
  if (retained.has("hardware") || retained.has("cores") || retained.has("users")) {
    const hardware = retained.has("hardware") ? oldNative : native;
    const cores = retained.has("cores") ? oldNative : native;
    const users = retained.has("users") ? oldNative : native;
    if (hardware || cores || users) {
      // NativeDashboard is assembled from three independently sampled
      // sections. Keep each one's actual fields, not the previous whole object.
      next.dashboard = {
        ...hardware,
        cpu: hardware?.cpu || cores?.cpu ? {
          ...hardware?.cpu,
          logicalLoads: cores?.cpu?.logicalLoads,
        } : undefined,
        apiIdentity: users?.apiIdentity,
      } as NativeDashboard;
    }
  }
  return next;
}
