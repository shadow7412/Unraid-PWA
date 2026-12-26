import type { DockerData, DockerOrganizerNode } from "../types";

export type DockerContainer = DockerData["containers"][number];
export type DockerFolder = Extract<DockerOrganizerNode, { type: "folder" }>;

export function dockerFolderKey(folder: DockerFolder): string {
  // Organizer IDs are opaque (and may literally contain "compose:"). Keep
  // virtual groups and real folders in different UI key namespaces.
  return (folder.source === "compose" ? "derived:" : "organizer:") + folder.id;
}

/** Compose grouping is a display projection of the existing inventory.
 * Native/legacy FolderView membership always wins, even when a root entry
 * for an explicitly assigned container precedes its folder. The projection
 * must not modify organizer metadata or create a writable Compose resource.
 */
export function projectDockerOrganizer(data: DockerData): DockerOrganizerNode[] {
  const byId = new Map(data.containers.map(container => [container.id, container]));
  const assigned = new Set<string>();
  const layout = data.organizer ?? [];
  const cleanFolder = (folder: DockerFolder): DockerFolder => ({
    ...folder,
    children: folder.children.flatMap<DockerOrganizerNode>(node => {
      if (node.type === "folder") return [cleanFolder(node)];
      if (!byId.has(node.containerId) || assigned.has(node.containerId)) return [];
      assigned.add(node.containerId);
      return [node];
    }),
  });
  // Resolve explicit folders first without changing their displayed order.
  const explicit = layout.map(node => node.type === "folder" ? cleanFolder(node) : node);
  const result: DockerOrganizerNode[] = [];
  const groups = new Map<string, DockerFolder>();
  function place(id: string) {
    const container = byId.get(id);
    if (!container || assigned.has(id)) return;
    assigned.add(id);
    const node: DockerOrganizerNode = { type: "container", containerId: id };
    const project = container.composeProject;
    if (typeof project !== "string" || !project.trim()) {
      result.push(node);
      return;
    }
    let folder = groups.get(project);
    if (!folder) {
      folder = { type: "folder", id: "compose:" + project, name: project, source: "compose", children: [] };
      groups.set(project, folder);
      result.push(folder);
    }
    folder.children.push(node);
  }
  for (const node of explicit) {
    if (node.type === "folder") result.push(node);
    else place(node.containerId);
  }
  // A missing/partial organizer cannot hide any live inventory.
  for (const container of data.containers) place(container.id);
  return result;
}

export function filterDockerOrganizer(data: DockerData, value: string, nodes = projectDockerOrganizer(data)): DockerOrganizerNode[] {
  const query = value.trim().toLowerCase();
  const containers = new Map(data.containers.map((container) => [container.id, container]));

  function filter(items: DockerOrganizerNode[], includeAll = !query): DockerOrganizerNode[] {
    return items.flatMap<DockerOrganizerNode>((item) => {
      if (item.type === "container") {
        const container = containers.get(item.containerId);
        if (!container) return [];
        const matches = [container.name, container.image, container.stateLabel, container.network, container.composeProject]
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

export function findDockerFolder(nodes: DockerOrganizerNode[], id: string, source?: DockerFolder["source"]): DockerFolder | undefined {
  for (const node of nodes) {
    if (node.type !== "folder") continue;
    if (node.id === id && node.source === source) return node;
    const found = findDockerFolder(node.children, id, source);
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
