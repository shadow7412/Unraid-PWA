import { Activity, ChevronDown, ChevronRight, CircleX, Folder, MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { useDockerLayoutMotion } from "../../hooks/useDockerLayoutMotion";
import { dockerIconProxyUrl } from "../../lib/ui";
import { countDockerOrganizer, dockerFolderKey, filterDockerOrganizer, findDockerFolder, folderContainers, projectDockerOrganizer } from "../../lib/dockerOrganizer";
import type { DockerData, DockerOrganizerNode } from "../../types";
import { FrostedCard } from "../FrostedCard";
import { DockerTileState, dockerTileStateLabel } from "./DockerTileState";
import { DockerLogo } from "../DockerLogo";
import { DockerUpdateStatus } from "./DockerUpdateStatus";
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
  const fullNodes = docker ? projectDockerOrganizer(docker) : [];
  const nodes = docker ? filterDockerOrganizer(docker, dockerSearch, fullNodes) : [];
  const containers = new Map(docker?.containers.map((item) => [item.id, item]));

  function structure(items:DockerOrganizerNode[]):unknown[]{
    return items.map(node=>node.type==="folder"
      ? [dockerFolderKey(node),node.name,structure(node.children)]
      : ["container:"+node.containerId,containers.get(node.containerId)?.name]);
  }
  const listRef=useDockerLayoutMotion(JSON.stringify(structure(fullNodes)),
    JSON.stringify([dockerSearch,Array.from(expanded).sort()]),Boolean(docker?.inventoryStale));

  function renderNodes(items: DockerOrganizerNode[]) {
    const groups: Array<{type:"tiles";items:Extract<DockerOrganizerNode,{type:"container"}>[]} | Extract<DockerOrganizerNode,{type:"folder"}>> = [];
    for(const item of items){
      if(item.type==="folder"){groups.push(item);continue;}
      const last=groups[groups.length-1];
      if(last?.type==="tiles")last.items.push(item);
      else groups.push({type:"tiles",items:[item]});
    }
    return groups.map(item => {
      if (item.type === "folder") {
        const key = dockerFolderKey(item);
        const open = searching || expanded.has(key);
        const Chevron = open ? ChevronDown : ChevronRight;
        // Search filters display only; action preview and counts cover the whole folder.
        const fullFolder = findDockerFolder(fullNodes, item.id, item.source) ?? item;
        const descendants = docker ? folderContainers(fullFolder, docker) : [];
        const running = descendants.filter(container => container.status === "running").length;
        const stopped = descendants.filter(container => container.status === "stopped").length;
        const other = descendants.length - running - stopped;
        return (
          <section className="docker-folder" key={key} data-folder-source={item.source??"organizer"}>
            <div className="docker-folder-header" data-docker-layout-key={"folder:"+key}>
            <button
              className="docker-folder-toggle"
              type="button"
              aria-expanded={open}
              disabled={searching}
              onClick={() => setExpanded((current) => {
                const next = new Set(current);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              })}
            >
              <Chevron size={18} aria-hidden="true" />
              {item.iconUrl ? <DockerLogo name={item.name} iconUrl={item.iconUrl} /> : <Folder size={18} aria-hidden="true" />}
              <span className="docker-folder-name">{item.name}</span>
              {item.source==="compose"&&<small className="docker-folder-source">Compose</small>}
              <span className="docker-folder-count" title={`${stopped} stopped${other ? `, ${other} other` : ""}`}>
                {running}/{descendants.length} running
              </span>
            </button>
            {item.source!=="compose" && folderWrites && descendants.some(container => container.status !== "unknown") && (
              <button type="button" className="icon-button docker-folder-action" aria-label={`Actions for ${item.name}`}
                title={`Start or stop containers in ${item.name}`}
                onClick={() => setFolderPlan({ folder: fullFolder, containers: descendants, serverId: activeServerId! })}>
                <MoreHorizontal size={18} aria-hidden="true" />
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
      return <div className="docker-tiles" key={"tiles-"+item.items[0].containerId}>
        {item.items.map(({containerId})=>{
          const container=containers.get(containerId);
          if(!container)return null;
          return (
            <article className="card docker-container-card" key={container.id} data-docker-layout-key={"container:"+container.id}>
              <button type="button" className="docker-tile-button" aria-label={`Open info for ${container.name}`} aria-description={dockerTileStateLabel(container,Boolean(docker?.inventoryStale))}
                onClick={()=>onOpenContainerInfo(container.id)}>
                <div className="docker-tile-heading">
                  <DockerLogo name={container.name} iconUrl={container.iconUrl} fallbackIconUrl={dockerIconProxyUrl(container.id,activeServerId??undefined)} />
                  <h3 className="docker-tile-name" title={container.name}>{container.name}</h3>
                  <DockerTileState container={container} stale={Boolean(docker?.inventoryStale)}/>
                </div>
                <div className="docker-tile-status">
                  {!docker?.inventoryStale&&<DockerUpdateStatus status={container.updateStatus}/>}
                </div>
              </button>
            </article>
          );
        })}
      </div>;
    });
  }

  return (
    <>
      <FrostedCard className="docker-overview">
        <div className="docker-toolbar" role="region" aria-label="Docker overview">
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
          <span className="docker-summary-running"><Activity size={15} aria-hidden="true"/> <strong>{docker?.summary.running ?? "—"}</strong> running</span>
          <span><CircleX size={15} aria-hidden="true"/> <strong>{docker?.summary.stopped ?? "—"}</strong> stopped</span>
        </div>
        </div>
      </FrostedCard>
      {docker?.inventoryStale && <p className="docker-search-count">Last known inventory · refresh unavailable</p>}
      {searching && <p className="docker-search-count">{countDockerOrganizer(nodes)} results</p>}
      <div className="docker-list" ref={listRef}>
        {renderNodes(nodes)}
        {docker && nodes.length === 0 && <p className="docker-empty">{searching ? "No matching containers or folders" : "No containers"}</p>}
      </div>
      {folderPlan && <DockerFolderActionsDialog plan={folderPlan} enabled={folderWrites && activeServerId === folderPlan.serverId} onClose={() => setFolderPlan(null)} />}
    </>
  );
}
