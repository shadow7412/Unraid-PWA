import { ArrowDownToLine, Check, Wrench } from "lucide-react";
import type { DockerData } from "../../types";

type UpdateStatus = DockerData["containers"][number]["updateStatus"];
export function dockerUpdateLabel(status: UpdateStatus) {
  switch (status) {
    case "UP_TO_DATE": return "Up to date";
    case "UPDATE_AVAILABLE": return "Update available";
    case "REBUILD_READY": return "Rebuild ready";
    default: return null;
  }
}

export function DockerUpdateStatus({status}:{status:UpdateStatus}) {
  const label=dockerUpdateLabel(status);
  if(!label)return null;
  const Icon=status==="UPDATE_AVAILABLE"?ArrowDownToLine:status==="REBUILD_READY"?Wrench:Check;
  return <span className={"docker-tile-update "+(status==="UP_TO_DATE"?"current":"attention")}
    aria-label={label} title={label}><Icon size={13} aria-hidden="true"/>{label}</span>;
}
