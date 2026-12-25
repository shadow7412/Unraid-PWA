import type { DockerData, DockerOrganizerNode } from "../types";

export function filterDockerOrganizer(data: DockerData, value: string): DockerOrganizerNode[] {
  const query = value.trim().toLowerCase();
  const containers = new Map(data.containers.map((container) => [container.id, container]));
  const nodes = data.organizer ?? data.containers.map(({ id }) => ({ type: "container" as const, containerId: id }));

  function filter(items: DockerOrganizerNode[], includeAll = !query): DockerOrganizerNode[] {
    return items.flatMap<DockerOrganizerNode>((item) => {
      if (item.type === "container") {
        const container = containers.get(item.containerId);
        if (!container) return [];
        const matches = [container.name, container.image, container.stateLabel, container.network]
          .join(" ").toLowerCase().includes(query);
        return includeAll || matches ? [item] : [];
      }
      const folderMatches = includeAll || item.name.toLowerCase().includes(query);
      const children = filter(item.children, folderMatches);
      return folderMatches || children.length > 0 ? [{ ...item, children }] : [];
    });
  }
  return filter(nodes);
}

export function countDockerOrganizer(nodes: DockerOrganizerNode[]): number {
  return nodes.reduce((count, node) => count + (node.type === "container" ? 1 : countDockerOrganizer(node.children)), 0);
}

export type DockerContainer = DockerData["containers"][number];
export type DockerFolder = Extract<DockerOrganizerNode, { type: "folder" }>;

export function findDockerFolder(nodes: DockerOrganizerNode[], id: string): DockerFolder | undefined {
  for (const node of nodes) {
    if (node.type !== "folder") continue;
    if (node.id === id) return node;
    const found = findDockerFolder(node.children, id);
    if (found) return found;
  }
}

export function folderContainers(folder: DockerFolder, data: DockerData): DockerContainer[] {
  const byId = new Map(data.containers.map(container => [container.id, container]));
  const seen = new Set<string>();
  const containers: DockerContainer[] = [];
  function walk(nodes: DockerOrganizerNode[]) {
    for (const node of nodes) {
      if (node.type === "folder") walk(node.children);
      else {
        const container = byId.get(node.containerId);
        if (!seen.has(node.containerId) && container) {
          seen.add(node.containerId);
          containers.push(container);
        }
      }
    }
  }
  walk(folder.children);
  return containers;
}
