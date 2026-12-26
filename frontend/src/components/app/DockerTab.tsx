import { Activity, ChevronDown, ChevronRight, CircleX, Folder, Info, Power, Zap, ZapOff, CircleHelp } from "lucide-react";
import { useState } from "react";
import { dockerIconProxyUrl } from "../../lib/ui";
import { countDockerOrganizer, filterDockerOrganizer, findDockerFolder, folderContainers } from "../../lib/dockerOrganizer";
import type { DockerData, DockerOrganizerNode } from "../../types";
import { FrostedCard } from "../FrostedCard";
import { IconRow } from "../IconRow";
import { SectionHeader } from "../SectionHeader";
import { StatusPill } from "../StatusPill";
import { DockerLogo } from "../DockerLogo";
import { DockerFolderActionsDialog, type FolderActionPlan } from "./DockerFolderActionsDialog";

type DockerTabProps = {
  docker: DockerData | null;
  activeServerId: string | null;
  canWriteControls: boolean;
  dockerSearch: string;
  onDockerSearchChange: (value: string) => void;
  onOpenContainerInfo: (containerId: string) => void;
};

export function DockerTab({ docker, activeServerId, canWriteControls, dockerSearch, onDockerSearchChange, onOpenContainerInfo }: DockerTabProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [folderPlan, setFolderPlan] = useState<FolderActionPlan | null>(null);
  // Do not offer writes for stale data from another server or an older BFF.
  const folderWrites = Boolean(canWriteControls && activeServerId && docker?.serverId === activeServerId && !docker?.inventoryStale);
  const searching = dockerSearch.trim().length > 0;
  const nodes = docker ? filterDockerOrganizer(docker, dockerSearch) : [];
  const containers = new Map(docker?.containers.map((item) => [item.id, item]));

  function renderNodes(items: DockerOrganizerNode[]) {
    return items.map((item) => {
      if (item.type === "folder") {
        const open = searching || expanded.has(item.id);
        const Chevron = open ? ChevronDown : ChevronRight;
        // Search filters display only; action preview and counts cover the whole folder.
        const fullFolder = findDockerFolder(docker?.organizer ?? [], item.id) ?? item;
        const descendants = docker ? folderContainers(fullFolder, docker) : [];
        const running = descendants.filter(container => container.status === "running").length;
        const stopped = descendants.filter(container => container.status === "stopped").length;
        const other = descendants.length - running - stopped;
        return (
          <section className="docker-folder" key={item.id}>
            <div className="docker-folder-header">
            <button
              className="docker-folder-toggle"
              type="button"
              aria-expanded={open}
              disabled={searching}
              onClick={() => setExpanded((current) => {
                const next = new Set(current);
                if (next.has(item.id)) next.delete(item.id);
                else next.add(item.id);
                return next;
              })}
            >
              <Chevron size={18} aria-hidden="true" />
              {item.iconUrl ? <DockerLogo name={item.name} iconUrl={item.iconUrl} /> : <Folder size={18} aria-hidden="true" />}
              <span className="docker-folder-name">{item.name}</span>
              <span className="docker-folder-count" title={`${stopped} stopped${other ? `, ${other} other` : ""}`}>
                {running}/{descendants.length} running
              </span>
            </button>
            {folderWrites && descendants.some(container => container.status !== "unknown") && (
              <button type="button" className="icon-button docker-folder-action" aria-label={`Actions for ${item.name}`}
                title={`Start or stop containers in ${item.name}`}
                onClick={() => setFolderPlan({ folder: fullFolder, containers: descendants, serverId: activeServerId! })}>
                <Power size={16} aria-hidden="true" />
              </button>
            )}
            </div>
            {open && (
              <div className="docker-folder-content">
                {item.children.length ? renderNodes(item.children) : <small className="docker-empty">Empty folder</small>}
              </div>
            )}
          </section>
        );
      }
      const container = containers.get(item.containerId);
      if (!container) return null;
      const autoStart = container.autoStart === true ? "Autostart on" : container.autoStart === false ? "Autostart off" : "Autostart unknown";
      const AutoStartIcon = container.autoStart === true ? Zap : container.autoStart === false ? ZapOff : CircleHelp;
      const digestMatch = container.image.match(/(sha256:)([a-f0-9]{64})$/i);
      const digestLabel = digestMatch ? digestMatch[1] + digestMatch[2].slice(0, 5) + "…" : null;
      const imagePrefix = digestMatch ? container.image.slice(0, -digestMatch[0].length) : container.image;
      return (
        <FrostedCard className="docker-container-card" key={container.id}>
          <div className="row">
            <div className="docker-title">
              <DockerLogo name={container.name} iconUrl={container.iconUrl} fallbackIconUrl={dockerIconProxyUrl(container.id,activeServerId??undefined)} />
              <h3 title={container.name}>{container.name}</h3>
            </div>
            <div className="docker-card-actions">
              <span className={"docker-autostart " + (container.autoStart === true ? "on" : "")} role="img" aria-label={autoStart} title={autoStart}><AutoStartIcon size={15} aria-hidden="true" /></span>
              <StatusPill status={container.status} />
              <button
                className="icon-button notification-archive"
                type="button"
                onClick={() => onOpenContainerInfo(container.id)}
                aria-label={`Open info for ${container.name}`}
                title="Container details"
              >
                <Info size={14} />
              </button>
            </div>
          </div>
          <small className="docker-image" title={container.image}>
            <span className="docker-image-prefix">{imagePrefix}</span>{digestLabel && <span className="docker-image-digest">{digestLabel}</span>}
          </small>
        </FrostedCard>
      );
    });
  }

  return (
    <>
      <FrostedCard className="docker-overview">
        <SectionHeader title="Docker Overview" />
        <label className="search-inline-label">
          <input
            className="search-inline-input"
            value={dockerSearch}
            onChange={(event) => onDockerSearchChange(event.target.value)}
            placeholder="Search containers or folders..."
            aria-label="Search containers or folders"
          />
        </label>
        <div className="docker-summary">
          <IconRow label="Running" value={`${docker?.summary.running ?? "—"}`} icon={Activity} />
          <IconRow label="Stopped" value={`${docker?.summary.stopped ?? "—"}`} icon={CircleX} />
        </div>
      </FrostedCard>
      {docker?.organizerSource === "flat" && !docker?.organizerRefreshing && <p className="docker-search-count">No folder groups supplied by this server.</p>}
      {docker?.inventoryStale && <p className="docker-search-count">Last known inventory · refresh unavailable</p>}
      {docker?.organizerSource === "legacy" && <p className="docker-search-count">FolderView layout · read-only organization</p>}
      {searching && <p className="docker-search-count">{countDockerOrganizer(nodes)} results · matching folders open automatically</p>}
      <div className="docker-list">
        {renderNodes(nodes)}
        {docker && nodes.length === 0 && <p className="docker-empty">{searching ? "No matching containers or folders" : "No containers"}</p>}
      </div>
      {folderPlan && <DockerFolderActionsDialog plan={folderPlan} enabled={folderWrites && activeServerId === folderPlan.serverId} onClose={() => setFolderPlan(null)} />}
    </>
  );
}
