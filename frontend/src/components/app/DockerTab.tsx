import { Activity, ChevronDown, ChevronRight, CircleX, Folder, Info } from "lucide-react";
import { useState } from "react";
import { dockerIconProxyUrl } from "../../lib/ui";
import { countDockerOrganizer, filterDockerOrganizer } from "../../lib/dockerOrganizer";
import type { DockerData, DockerOrganizerNode } from "../../types";
import { FrostedCard } from "../FrostedCard";
import { IconRow } from "../IconRow";
import { SectionHeader } from "../SectionHeader";
import { StatusPill } from "../StatusPill";
import { DockerLogo } from "../DockerLogo";

type DockerTabProps = {
  docker: DockerData | null;
  dockerSearch: string;
  onDockerSearchChange: (value: string) => void;
  onOpenContainerInfo: (containerId: string) => void;
};

export function DockerTab({ docker, dockerSearch, onDockerSearchChange, onOpenContainerInfo }: DockerTabProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const searching = dockerSearch.trim().length > 0;
  const nodes = docker ? filterDockerOrganizer(docker, dockerSearch) : [];
  const containers = new Map(docker?.containers.map((item) => [item.id, item]));

  function renderNodes(items: DockerOrganizerNode[]) {
    return items.map((item) => {
      if (item.type === "folder") {
        const open = searching || expanded.has(item.id);
        const Chevron = open ? ChevronDown : ChevronRight;
        return (
          <section className="docker-folder" key={item.id}>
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
              <Folder size={18} aria-hidden="true" />
              <span className="docker-folder-name">{item.name}</span>
              <span className="docker-folder-count">{countDockerOrganizer(item.children)}</span>
            </button>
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
      return (
        <FrostedCard className="docker-container-card" key={container.id}>
          <div className="row">
            <div className="docker-title">
              <DockerLogo name={container.name} iconUrl={container.iconUrl} fallbackIconUrl={dockerIconProxyUrl(container.id)} />
              <h3>{container.name}</h3>
            </div>
            <div className="docker-card-actions">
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
          <small className="docker-image">{container.image}</small>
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
          <IconRow label="Running" value={`${docker?.summary.running ?? 0}`} icon={Activity} />
          <IconRow label="Stopped" value={`${docker?.summary.stopped ?? 0}`} icon={CircleX} />
        </div>
      </FrostedCard>
      {searching && <p className="docker-search-count">{countDockerOrganizer(nodes)} results · matching folders open automatically</p>}
      <div className="docker-list">
        {renderNodes(nodes)}
        {docker && nodes.length === 0 && <p className="docker-empty">{searching ? "No matching containers or folders" : "No containers"}</p>}
      </div>
    </>
  );
}
