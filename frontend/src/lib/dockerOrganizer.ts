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
